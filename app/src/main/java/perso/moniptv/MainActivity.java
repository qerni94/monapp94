package perso.moniptv;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.text.InputType;
import android.widget.EditText;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Écran principal : l'interface (HTML/JS dans assets/web) affichée dans une WebView.
 * Les touches de la télécommande sont envoyées à l'interface, qui gère la navigation.
 */
public class MainActivity extends Activity {

    private WebView web;
    private boolean pageReady = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        web = new WebView(this);
        web.setBackgroundColor(0xFF0B0C10);
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        // permet à l'interface (fichier local) d'interroger le serveur IPTV directement
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);

        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                pageReady = true;
            }
        });
        web.addJavascriptInterface(new Bridge(), "Android");
        web.loadUrl("file:///android_asset/web/index.html");
        web.requestFocus();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (pageReady) js("window.onTvResume && window.onTvResume()");
    }

    private void js(final String code) {
        web.post(new Runnable() {
            @Override
            public void run() {
                web.evaluateJavascript(code, null);
            }
        });
    }

    /** Toutes les touches de la télécommande passent par l'interface. */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        String key = null;
        switch (event.getKeyCode()) {
            case KeyEvent.KEYCODE_DPAD_UP: key = "up"; break;
            case KeyEvent.KEYCODE_DPAD_DOWN: key = "down"; break;
            case KeyEvent.KEYCODE_DPAD_LEFT: key = "left"; break;
            case KeyEvent.KEYCODE_DPAD_RIGHT: key = "right"; break;
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER:
            case KeyEvent.KEYCODE_BUTTON_A: key = "enter"; break;
            case KeyEvent.KEYCODE_BACK:
            case KeyEvent.KEYCODE_ESCAPE:
            case KeyEvent.KEYCODE_BUTTON_B: key = "back"; break;
            case KeyEvent.KEYCODE_MENU: key = "menu"; break;
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE: key = "playpause"; break;
            default: break;
        }
        // pendant la saisie au clavier, on laisse les touches au champ de texte (sauf retour)
        if (key == null || !pageReady) return super.dispatchKeyEvent(event);
        if (event.getAction() == KeyEvent.ACTION_DOWN) {
            js("window.tvKey && window.tvKey('" + key + "')");
        }
        return true;
    }

    /** Fonctions appelées depuis l'interface (JavaScript). */
    private class Bridge {
        private SharedPreferences prefs() {
            return getSharedPreferences("moniptv", Context.MODE_PRIVATE);
        }

        @JavascriptInterface
        public String load() {
            return prefs().getString("config", "");
        }

        @JavascriptInterface
        public void save(String json) {
            prefs().edit().putString("config", json).apply();
        }

        /**
         * Lance la lecture. playlist = tableau JSON [{url, title}], index = élément à lire,
         * live = true pour la TV en direct (zapping haut/bas).
         */
        @JavascriptInterface
        public void play(String playlistJson, int index, boolean live) {
            try {
                JSONArray arr = new JSONArray(playlistJson);
                String[] urls = new String[arr.length()];
                String[] titles = new String[arr.length()];
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.getJSONObject(i);
                    urls[i] = o.optString("url");
                    titles[i] = o.optString("title");
                }
                Intent it = new Intent(MainActivity.this, PlayerActivity.class);
                it.putExtra("urls", urls);
                it.putExtra("titles", titles);
                it.putExtra("index", index);
                it.putExtra("live", live);
                startActivity(it);
            } catch (Exception e) {
                js("window.toast && window.toast('Lecture impossible')");
            }
        }

        /** Position de reprise (en secondes) enregistrée par le lecteur pour une vidéo. */
        @JavascriptInterface
        public double resumeOf(String url) {
            return prefs().getLong("pos:" + url, 0) / 1000.0;
        }

        /**
         * Toutes les progressions connues : { "<url>": { "pos": secondes, "seen": true } }.
         * Sert à l'interface pour « Continuer à regarder » et marquer les épisodes vus.
         */
        @JavascriptInterface
        public String progressAll() {
            JSONObject out = new JSONObject();
            try {
                java.util.Map<String, ?> all = prefs().getAll();
                for (String k : all.keySet()) {
                    String url = null;
                    boolean seen = false;
                    double pos = 0;
                    if (k.startsWith("pos:")) { url = k.substring(4); pos = ((Number) all.get(k)).longValue() / 1000.0; }
                    else if (k.startsWith("seen:")) { url = k.substring(5); seen = Boolean.TRUE.equals(all.get(k)); }
                    else continue;
                    JSONObject e = out.optJSONObject(url);
                    if (e == null) { e = new JSONObject(); out.put(url, e); }
                    if (pos > 0) e.put("pos", pos);
                    if (seen) e.put("seen", true);
                }
            } catch (Exception ignored) {}
            return out.toString();
        }

        /**
         * Saisie de texte : ouvre une vraie fenêtre Android avec le clavier de la TV
         * (le clavier ne s'ouvre pas de façon fiable dans la page elle-même).
         */
        @JavascriptInterface
        public void askText(final String id, final String label, final String value, final boolean password) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    final EditText et = new EditText(MainActivity.this);
                    et.setSingleLine(true);
                    et.setText(value);
                    et.setSelection(et.getText().length());
                    et.setInputType(password
                            ? InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD
                            : InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
                    AlertDialog dlg = new AlertDialog.Builder(MainActivity.this)
                            .setTitle(label)
                            .setView(et)
                            .setPositiveButton("OK", new DialogInterface.OnClickListener() {
                                @Override
                                public void onClick(DialogInterface d, int w) {
                                    js("window.onTextInput && window.onTextInput(" + JSONObject.quote(id) + ","
                                            + JSONObject.quote(et.getText().toString()) + ")");
                                }
                            })
                            .setNegativeButton("Annuler", null)
                            .create();
                    if (dlg.getWindow() != null) {
                        dlg.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE);
                    }
                    dlg.show();
                    et.requestFocus();
                }
            });
        }

        @JavascriptInterface
        public void showKeyboard() {
            web.post(new Runnable() {
                @Override
                public void run() {
                    web.requestFocus();
                    InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                    if (imm != null) imm.showSoftInput(web, InputMethodManager.SHOW_IMPLICIT);
                }
            });
        }

        @JavascriptInterface
        public void hideKeyboard() {
            web.post(new Runnable() {
                @Override
                public void run() {
                    InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                    if (imm != null) imm.hideSoftInputFromWindow(web.getWindowToken(), 0);
                }
            });
        }

        /** Ouvre un lien (bande-annonce YouTube) dans l'appli YouTube ou le navigateur de la TV. */
        @JavascriptInterface
        public void openUrl(final String url) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent it = new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url));
                        it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(it);
                    } catch (Exception e) {
                        js("window.toast && window.toast('Impossible d\\'ouvrir la bande-annonce')");
                    }
                }
            });
        }

        @JavascriptInterface
        public void exit() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    finish();
                }
            });
        }
    }
}
