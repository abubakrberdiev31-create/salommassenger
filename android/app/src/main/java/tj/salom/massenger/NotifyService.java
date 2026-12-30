package tj.salom.massenger;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.webkit.CookieManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

// Держит связь с сервером, пока приложение закрыто, и показывает уведомления.
public class NotifyService extends Service {
    private static final int ONGOING = 1, CALL = 2;
    private static final String MESSAGES = "messages", CALLS = "calls", BACKGROUND = "background";
    private volatile boolean running;
    private Thread worker;
    private NotificationManager manager;
    private SharedPreferences prefs;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        prefs = getSharedPreferences("notify", MODE_PRIVATE);
        createChannels();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification n = builder(BACKGROUND)
                .setContentTitle("SalomMassenger")
                .setContentText("Ждём новые сообщения")
                .setOngoing(true)
                .build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(ONGOING, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        else startForeground(ONGOING, n);
        if (worker == null) {
            running = true;
            worker = new Thread(this::listen);
            worker.start();
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        if (worker != null) worker.interrupt();
        super.onDestroy();
    }

    private void createChannels() {
        if (Build.VERSION.SDK_INT < 26) return;
        AudioAttributes audio = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build();
        NotificationChannel messages = new NotificationChannel(MESSAGES, "Сообщения", NotificationManager.IMPORTANCE_HIGH);
        messages.setSound(sound(), audio);
        messages.enableVibration(true);
        NotificationChannel calls = new NotificationChannel(CALLS, "Звонки", NotificationManager.IMPORTANCE_HIGH);
        calls.setSound(sound(), audio);
        calls.enableVibration(true);
        manager.createNotificationChannel(messages);
        manager.createNotificationChannel(calls);
        manager.createNotificationChannel(new NotificationChannel(BACKGROUND, "Работа в фоне", NotificationManager.IMPORTANCE_MIN));
    }

    private Uri sound() {
        return Uri.parse("android.resource://" + getPackageName() + "/" + R.raw.salom);
    }

    @SuppressWarnings("deprecation")
    private Notification.Builder builder(String channel) {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(this, channel);
        } else {
            b = new Notification.Builder(this);
            if (!channel.equals(BACKGROUND)) b.setSound(sound()).setPriority(Notification.PRIORITY_HIGH);
        }
        return b.setSmallIcon(R.drawable.notify).setContentIntent(open);
    }

    private HttpURLConnection open(String path) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(MainActivity.SERVER + path).openConnection();
        String cookie = CookieManager.getInstance().getCookie(MainActivity.SERVER);
        if (cookie != null) c.setRequestProperty("Cookie", cookie);
        c.setConnectTimeout(20000);
        c.setReadTimeout(70000);
        return c;
    }

    private BufferedReader reader(HttpURLConnection c) throws IOException {
        return new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8));
    }

    private void listen() {
        long pause = 5000;
        while (running) {
            HttpURLConnection c = null;
            try {
                String me = catchUp();
                if (me == null) {
                    // не вошли в аккаунт: ничего не показываем
                    manager.cancel(CALL);
                    pause = 30000;
                } else {
                    c = open("/api/events?client=android-notify");
                    long until = System.currentTimeMillis() + 10 * 60000;
                    try (BufferedReader in = reader(c)) {
                        String line, event = "";
                        // раз в 10 минут переподключаемся, чтобы бесплатный сервер не засыпал
                        while (running && System.currentTimeMillis() < until && (line = in.readLine()) != null) {
                            if (line.startsWith("event: ")) event = line.substring(7);
                            else if (line.startsWith("data: ")) handle(me, event, new JSONObject(line.substring(6)));
                        }
                    }
                    pause = 3000;
                }
            } catch (Exception e) {
                pause = Math.min(pause * 2, 60000);
            } finally {
                if (c != null) c.disconnect();
            }
            try {
                Thread.sleep(pause);
            } catch (InterruptedException e) {
                return;
            }
        }
    }

    // Показывает то, что пришло, пока не было связи. Возвращает мой номер или null, если не вошли.
    private String catchUp() throws Exception {
        HttpURLConnection c = open("/api/state");
        try {
            if (c.getResponseCode() == 401) return null;
            StringBuilder text = new StringBuilder();
            try (BufferedReader in = reader(c)) {
                String line;
                while ((line = in.readLine()) != null) text.append(line);
            }
            JSONObject state = new JSONObject(text.toString());
            String me = state.getJSONObject("me").getString("phone");
            JSONArray messages = state.getJSONArray("messages");
            for (int i = 0; i < messages.length(); i++) {
                JSONObject m = messages.getJSONObject(i);
                if (me.equals(m.getString("to")) && !m.optBoolean("read")) {
                    String from = m.getString("from");
                    message(m, state.getJSONObject("names").optString(from, from));
                }
            }
            return me;
        } finally {
            c.disconnect();
        }
    }

    private void handle(String me, String event, JSONObject data) throws Exception {
        if (event.equals("message") && me.equals(data.getString("to"))) {
            message(data, data.optString("name", data.getString("from")));
        } else if (event.equals("signal")) {
            String type = data.optString("type");
            if (type.equals("offer") && !MainActivity.visible) {
                Notification n = builder(CALLS)
                        .setContentTitle(data.optString("name"))
                        .setContentText(data.optBoolean("video") ? "Входящий видеозвонок" : "Входящий аудиозвонок")
                        .setCategory(Notification.CATEGORY_CALL)
                        .setAutoCancel(true)
                        .setTimeoutAfter(40000)
                        .build();
                n.flags |= Notification.FLAG_INSISTENT; // звенит, пока не откроют
                manager.notify(CALL, n);
            } else if (type.equals("end")) {
                manager.cancel(CALL);
            }
        } else if (event.equals("taken")) {
            manager.cancel(CALL);
        }
    }

    private void message(JSONObject m, String name) throws Exception {
        long time = m.getLong("time");
        if (time <= prefs.getLong("last", 0)) return; // уже показывали
        prefs.edit().putLong("last", time).apply();
        if (MainActivity.visible) return;
        String type = m.optString("type");
        String text = type.equals("voice") ? "🎤 Голосовое сообщение" : type.equals("circle") ? "⭕ Кружок"
                : type.equals("image") ? "📷 Фото" : type.equals("video") ? "🎬 Видео"
                : type.equals("file") ? "📄 " + m.optString("fileName") : m.optString("text");
        manager.notify(m.getString("from").hashCode(), builder(MESSAGES)
                .setContentTitle(name)
                .setContentText(text)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .build());
    }
}
