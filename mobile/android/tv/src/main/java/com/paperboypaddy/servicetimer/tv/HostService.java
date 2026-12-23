package com.paperboypaddy.servicetimer.tv;

import android.app.*;
import android.content.Intent;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

public final class HostService extends Service {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable refresh = new Runnable() {
        @Override public void run() {
            HostRuntime.refresh();
            handler.postDelayed(this, 3 * 60 * 1000L);
        }
    };
    @Override public void onCreate() {
        super.onCreate();
        NotificationChannel channel = new NotificationChannel("tv-host", "TV kiosk", NotificationManager.IMPORTANCE_LOW);
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
        PendingIntent open = PendingIntent.getActivity(this, 1, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(this, "tv-host")
            .setSmallIcon(android.R.drawable.ic_media_play).setContentTitle("Service Timer TV")
            .setContentText("Local kiosk is ready for the remote app").setContentIntent(open).setOngoing(true).build();
        startForeground(174, notification);
        handler.postDelayed(refresh, 3 * 60 * 1000L);
    }
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        HostRuntime.start(this, BuildConfig.DEBUG && intent != null && intent.getBooleanExtra("qaSyntheticPco", false));
        return START_STICKY;
    }
    @Override public void onDestroy() {
        handler.removeCallbacks(refresh);
        HostRuntime.stop(this);
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
