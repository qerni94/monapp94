package perso.moniptv;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PictureInPictureParams;
import android.content.Context;
import android.content.DialogInterface;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Rational;
import android.view.Display;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.TextView;
import android.widget.Toast;

import androidx.media3.ui.AspectRatioFrameLayout;

import androidx.annotation.NonNull;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.Tracks;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector;
import androidx.media3.ui.PlayerView;

/**
 * Lecteur vidéo plein écran (ExoPlayer).
 * TV en direct : haut/bas = chaîne précédente/suivante, OK = infos.
 * Films/séries : OK = pause, gauche/droite = reculer/avancer, reprise là où on s'était arrêté,
 * enchaînement automatique des épisodes.
 */
@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
public class PlayerActivity extends Activity {

    private ExoPlayer player;
    private PlayerView view;
    private TextView info;
    private String[] urls;
    private String[] titles;
    private int index;
    private boolean live;
    private boolean triedHls = false;
    private int resizeMode = 0;              // 0 = ajusté, 1 = zoom, 2 = étiré
    private final float[] speeds = {0.5f, 1f, 1.25f, 1.5f, 2f};
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable hideInfo = new Runnable() {
        @Override
        public void run() {
            info.setVisibility(View.GONE);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setContentView(R.layout.activity_player);
        view = findViewById(R.id.player_view);
        info = findViewById(R.id.channel_info);

        urls = getIntent().getStringArrayExtra("urls");
        titles = getIntent().getStringArrayExtra("titles");
        index = getIntent().getIntExtra("index", 0);
        live = getIntent().getBooleanExtra("live", false);
        if (urls == null || urls.length == 0) {
            finish();
            return;
        }

        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
                .setUserAgent("Mozilla/5.0")
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(15000)
                .setReadTimeoutMs(20000);

        // mémoire tampon plus large : moins de coupures quand la connexion fait un petit trou
        DefaultLoadControl load = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(15000, 60000, 2000, 4000)
                .build();

        // MEILLEURE IMAGE
        // 1. toujours la version la plus haute qualité du flux (HLS à plusieurs qualités :
        //    on ne démarre pas en basse définition pour monter ensuite)
        DefaultTrackSelector selector = new DefaultTrackSelector(this);
        selector.setParameters(selector.buildUponParameters()
                .setForceHighestSupportedBitrate(true)
                .build());
        // 2. décodage matériel de la Fire TV, avec repli sur un autre décodeur si un flux pose problème
        DefaultRenderersFactory renderers = new DefaultRenderersFactory(this)
                .setEnableDecoderFallback(true);

        player = new ExoPlayer.Builder(this, renderers)
                .setTrackSelector(selector)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(http))
                .setLoadControl(load)
                .setSeekBackIncrementMs(10000)
                .setSeekForwardIncrementMs(30000)
                .build();
        view.setPlayer(player);
        view.setKeepScreenOn(true);
        if (live) {
            view.setUseController(false); // en direct : pas de barre, zapping haut/bas
        } else {
            // films/séries : bouton sous-titres + réglages (langue audio / sous-titres) dans la barre
            view.setShowSubtitleButton(true);
        }

        player.addListener(new Player.Listener() {
            @Override
            public void onPlayerError(@NonNull PlaybackException error) {
                // certains serveurs ne fournissent le direct qu'en HLS (.m3u8)
                String u = urls[index];
                if (live && !triedHls && u.endsWith(".ts")) {
                    triedHls = true;
                    urls[index] = u.substring(0, u.length() - 3) + ".m3u8";
                    start(0);
                    return;
                }
                Toast.makeText(PlayerActivity.this, "Lecture impossible : " + error.getErrorCodeName(), Toast.LENGTH_LONG).show();
            }

            @Override
            public void onTracksChanged(@NonNull Tracks tracks) {
                matchFrameRate();
            }

            @Override
            public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_ENDED && !live) {
                    savePosition(true);
                    if (index + 1 < urls.length) {   // épisode suivant
                        index++;
                        start(0);
                    } else {
                        finish();
                    }
                }
            }
        });

        long resume = live ? 0 : prefs().getLong("pos:" + urls[index], 0);
        start(resume);
    }

    private SharedPreferences prefs() {
        return getSharedPreferences("moniptv", Context.MODE_PRIVATE);
    }

    private void start(long positionMs) {
        player.setMediaItem(MediaItem.fromUri(Uri.parse(urls[index])));
        player.prepare();
        if (positionMs > 30000) player.seekTo(positionMs - 5000);
        player.setPlayWhenReady(true);
        showInfo();
    }

    /**
     * 3. Cale la fréquence de l'écran sur celle de la vidéo (24 i/s pour un film, 25 ou 50 pour la TV…).
     * Évite les petites saccades régulières (« judder ») dans les mouvements de caméra.
     * L'écran peut devenir noir une seconde le temps que la TV change de fréquence.
     */
    private void matchFrameRate() {
        if (Build.VERSION.SDK_INT < 23 || player == null) return;
        try {
            Format f = player.getVideoFormat();
            if (f == null || f.frameRate <= 0) return;
            Display d = getWindowManager().getDefaultDisplay();
            Display.Mode cur = d.getMode();
            Display.Mode best = null;
            for (Display.Mode m : d.getSupportedModes()) {
                if (m.getPhysicalWidth() != cur.getPhysicalWidth() || m.getPhysicalHeight() != cur.getPhysicalHeight()) continue;
                float ratio = m.getRefreshRate() / f.frameRate;
                float n = Math.round(ratio);
                if (n < 1 || Math.abs(ratio - n) > 0.01f) continue;   // multiple exact seulement
                if (best == null || m.getRefreshRate() < best.getRefreshRate()) best = m;
            }
            if (best != null && best.getModeId() != cur.getModeId()) {
                WindowManager.LayoutParams lp = getWindow().getAttributes();
                lp.preferredDisplayModeId = best.getModeId();
                getWindow().setAttributes(lp);
            }
        } catch (Exception ignored) {
            // si la TV refuse, on garde la fréquence actuelle
        }
    }

    private void showInfo() {
        String t = titles != null && index < titles.length ? titles[index] : "";
        if (live) t = (index + 1) + "   " + t;
        info.setText(t);
        info.setVisibility(View.VISIBLE);
        handler.removeCallbacks(hideInfo);
        handler.postDelayed(hideInfo, 3500);
    }

    // ---------- menu d'options du lecteur (touche ≡) ----------
    private void openOptions() {
        final java.util.ArrayList<String> items = new java.util.ArrayList<>();
        final java.util.ArrayList<Integer> acts = new java.util.ArrayList<>(); // 0 ratio, 1 vitesse, 2 début, 3 pip
        items.add("Ratio d'aspect");            acts.add(0);
        items.add("Vitesse de lecture");        acts.add(1);
        if (!live) { items.add("Lire depuis le début"); acts.add(2); }
        if (Build.VERSION.SDK_INT >= 26 && getPackageManager().hasSystemFeature("android.software.picture_in_picture")) {
            items.add("Image dans l'image");    acts.add(3);
        }
        new AlertDialog.Builder(this)
                .setTitle("Lecteur")
                .setItems(items.toArray(new String[0]), new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int which) {
                        switch (acts.get(which)) {
                            case 0: cycleAspect(); break;
                            case 1: chooseSpeed(); break;
                            case 2: if (player != null) player.seekTo(0); break;
                            case 3: enterPip(); break;
                        }
                    }
                })
                .show();
    }

    private void cycleAspect() {
        resizeMode = (resizeMode + 1) % 3;
        int mode = AspectRatioFrameLayout.RESIZE_MODE_FIT;
        String name = "Ajusté";
        if (resizeMode == 1) { mode = AspectRatioFrameLayout.RESIZE_MODE_ZOOM; name = "Zoom (remplir)"; }
        else if (resizeMode == 2) { mode = AspectRatioFrameLayout.RESIZE_MODE_FILL; name = "Étiré"; }
        view.setResizeMode(mode);
        Toast.makeText(this, "Image : " + name, Toast.LENGTH_SHORT).show();
    }

    private void chooseSpeed() {
        final String[] labels = {"0.5×", "Normale", "1.25×", "1.5×", "2×"};
        new AlertDialog.Builder(this)
                .setTitle("Vitesse de lecture")
                .setItems(labels, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int which) {
                        if (player != null) player.setPlaybackSpeed(speeds[which]);
                        Toast.makeText(PlayerActivity.this, "Vitesse : " + labels[which], Toast.LENGTH_SHORT).show();
                    }
                })
                .show();
    }

    private void enterPip() {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            PictureInPictureParams.Builder pb = new PictureInPictureParams.Builder();
            if (Build.VERSION.SDK_INT >= 26) pb.setAspectRatio(new Rational(16, 9));
            enterPictureInPictureMode(pb.build());
        } catch (Exception e) {
            Toast.makeText(this, "Image dans l'image non disponible sur cet appareil", Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean inPip, android.content.res.Configuration newConfig) {
        super.onPictureInPictureModeChanged(inPip, newConfig);
        if (view != null) view.setUseController(!inPip && !live);
    }

    private void zap(int delta) {
        if (urls.length < 2) return;
        index = (index + delta + urls.length) % urls.length;
        triedHls = false;
        start(0);
    }

    /** Retient où on en est dans un film / épisode (pour la reprise). */
    private void savePosition(boolean finished) {
        if (live || player == null) return;
        long pos = player.getCurrentPosition();
        long dur = player.getDuration();
        SharedPreferences.Editor e = prefs().edit();
        String key = "pos:" + urls[index];
        if (finished || (dur != C.TIME_UNSET && dur > 0 && pos > dur * 0.92)) {
            e.remove(key);
            e.putBoolean("seen:" + urls[index], true);
        } else if (pos > 30000) {
            e.putLong(key, pos);
        }
        e.apply();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getAction() == KeyEvent.ACTION_DOWN) {
            int k = event.getKeyCode();
            if (k == KeyEvent.KEYCODE_MENU) { openOptions(); return true; }
            if (live) {
                if (k == KeyEvent.KEYCODE_DPAD_UP || k == KeyEvent.KEYCODE_CHANNEL_UP) { zap(-1); return true; }
                if (k == KeyEvent.KEYCODE_DPAD_DOWN || k == KeyEvent.KEYCODE_CHANNEL_DOWN) { zap(1); return true; }
                if (k == KeyEvent.KEYCODE_DPAD_CENTER || k == KeyEvent.KEYCODE_ENTER) { showInfo(); return true; }
            } else if (!view.isControllerFullyVisible()) {
                // barre cachée : OK = pause/lecture, gauche/droite = -10 s / +30 s
                if (k == KeyEvent.KEYCODE_DPAD_CENTER || k == KeyEvent.KEYCODE_ENTER) {
                    player.setPlayWhenReady(!player.getPlayWhenReady());
                    view.showController();
                    return true;
                }
                if (k == KeyEvent.KEYCODE_DPAD_LEFT) { player.seekBack(); view.showController(); return true; }
                if (k == KeyEvent.KEYCODE_DPAD_RIGHT) { player.seekForward(); view.showController(); return true; }
            }
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    protected void onPause() {
        super.onPause();
        savePosition(false);
        if (player != null) player.setPlayWhenReady(false);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (player != null) player.setPlayWhenReady(true);
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        handler.removeCallbacksAndMessages(null);
        if (player != null) {
            player.release();
            player = null;
        }
    }
}
