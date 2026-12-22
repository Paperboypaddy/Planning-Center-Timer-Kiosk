package com.paperboypaddy.servicetimer;

import android.app.*;
import android.content.*;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.os.*;
import android.text.InputType;
import android.view.*;
import android.view.inputmethod.InputMethodManager;
import android.widget.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Consumer;
import java.text.SimpleDateFormat;
import org.json.*;

public class MainActivity extends Activity {
    private static final int BG=0xff0b1017, CARD=0xff182333, INK=0xfff3f7ff, DIM=0xffafbdd1,
            MINT=0xff65dfc4, RED=0xffff767d, GOLD=0xffffcb62;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private KioskClient api;
    private Discovery discovery;
    private String origin, kiosk;
    private LinearLayout content;
    private TextView clock, phase, message, status;
    private ScrollView scroll;
    private JSONObject timer;
    private JSONArray plans;
    private int generation;
    private boolean active, busy, polling, scanning;
    private long received, nextPoll, nextScan;
    private AlertDialog dialog;
    private final Set<String> candidates = new HashSet<>();

    @Override public void onCreate(Bundle bundle) {
        super.onCreate(bundle);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);
        scroll = new ScrollView(this);
        scroll.setBackgroundColor(BG);
        content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(17),dp(13),dp(17),dp(32));
        scroll.addView(content);
        setContentView(scroll);
        search();
    }
    @Override public void onResume() {
        super.onResume();
        active = true;
        if (scanning && !busy) scan();
        nextPoll = 0;
        ui.post(loop);
    }
    @Override public void onPause() {
        active = false;
        ui.removeCallbacks(loop);
        stopDiscovery();
        super.onPause();
    }
    @Override public void onDestroy() {
        generation++;
        worker.shutdownNow();
        probes.shutdownNow();
        if (dialog != null) dialog.dismiss();
        super.onDestroy();
    }
    private final Runnable loop = new Runnable() {
        public void run() {
            if (!active) return;
            long now = SystemClock.elapsedRealtime();
            if (scanning && !busy && now >= nextScan) scan();
            if (timer != null && !busy && !polling && now >= nextPoll) poll();
            if (clock != null) tick(now);
            ui.postDelayed(this,150);
        }
    };

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private LinearLayout row() {
        LinearLayout r = new LinearLayout(this);
        r.setGravity(Gravity.CENTER_VERTICAL);
        content.addView(r, -1, -2);
        return r;
    }
    private TextView label(LinearLayout parent,String value,int size,int color) {
        TextView t = new TextView(this);
        t.setText(value);
        t.setTextSize(size);
        t.setTextColor(color);
        t.setPadding(0,dp(6),0,dp(6));
        if (size >= 18) t.setTypeface(Typeface.DEFAULT_BOLD);
        if (parent.getOrientation()==LinearLayout.HORIZONTAL)
            parent.addView(t,new LinearLayout.LayoutParams(0,-2,1));
        else parent.addView(t,-1,-2);
        return t;
    }
    private TextView center(String value,int size,int color) {
        TextView t = label(content,value,size,color);
        t.setGravity(Gravity.CENTER);
        return t;
    }
    private Button button(LinearLayout parent,String value,boolean primary,Runnable click) {
        Button b = new Button(this);
        b.setAllCaps(false);
        b.setText(value);
        b.setTextSize(15);
        b.setTextColor(primary ? BG : INK);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setPadding(dp(9),dp(11),dp(9),dp(11));
        b.setMinHeight(dp(50));
        GradientDrawable fill = new GradientDrawable();
        fill.setColor(primary ? MINT : CARD);
        fill.setCornerRadius(dp(12));
        b.setBackground(new android.graphics.drawable.RippleDrawable(
                android.content.res.ColorStateList.valueOf(0x4477ffee),fill,null));
        boolean horizontal = parent.getOrientation()==LinearLayout.HORIZONTAL;
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(horizontal?0:-1,-2,horizontal?1:0);
        lp.setMargins(dp(3),dp(4),dp(3),dp(4));
        parent.addView(b,lp);
        if (click == null) { b.setEnabled(false); b.setAlpha(.45f); }
        else b.setOnClickListener(v -> { if (!busy) click.run(); });
        return b;
    }
    private EditText field(LinearLayout parent,String hint,int type) {
        EditText f = new EditText(this);
        f.setHint(hint);
        f.setInputType(type);
        f.setSingleLine();
        f.setTextColor(INK);
        f.setHintTextColor(DIM);
        parent.addView(f,-1,-2);
        return f;
    }
    private void clear() {
        content.removeAllViews();
        clock = null;
        status = null;
        message = label(content,"",14,RED);
        message.setVisibility(View.GONE);
    }
    private void note(String text) {
        message.setText(text);
        message.setVisibility(text.isEmpty()?View.GONE:View.VISIBLE);
        if (!text.isEmpty()) scroll.scrollTo(0,0);
    }
    private void show(AlertDialog.Builder builder) {
        if (dialog != null) dialog.dismiss();
        dialog = builder.show();
    }
    private void confirm(String title,String prompt,Runnable action) {
        show(new AlertDialog.Builder(this).setTitle(title).setMessage(prompt)
            .setNegativeButton("Cancel",null).setPositiveButton("Continue",(d,w)->action.run()));
    }
    private static JSONObject json(Object... pairs) {
        JSONObject o = new JSONObject();
        try { for(int i=0;i<pairs.length;i+=2) o.put((String)pairs[i],pairs[i+1]); }
        catch (JSONException e) { throw new IllegalArgumentException(e); }
        return o;
    }

    private final ExecutorService probes=Executors.newFixedThreadPool(3);
    private final Map<String,Button> visible=new LinkedHashMap<>();
    private final Map<String,String> endpoints=new HashMap<>();
    private final Map<String,String> names=new HashMap<>();
    private LinearLayout devices;
    private TextView scanStatus;
    private int scanId;
    private String reconnectId;

    private void search() { search(null); }
    private void search(String reconnect) {
        generation++;
        reconnectId=reconnect;
        if (dialog != null) dialog.dismiss();
        busy=polling=false;
        scanning=true;
        timer=null;
        origin=null;
        api=null;
        clear();
        scroll.scrollTo(0,0);
        label(content,"SERVICE TIMER",14,MINT);
        label(content,"Choose a kiosk",28,INK);
        scanStatus=label(content,"Searching the local network…",15,DIM);
        devices=new LinearLayout(this);
        devices.setOrientation(LinearLayout.VERTICAL);
        content.addView(devices,-1,-2);
        button(content,"Search again",false,()->{ reconnectId=null; scan(); });
        button(content,"Enter an address",false,()->{
            reconnectId=null;
            EditText input=new EditText(this);
            input.setHint("kiosk.local");
            show(new AlertDialog.Builder(this).setTitle("Kiosk hostname or IP").setView(input)
                .setPositiveButton("Connect",(d,w)->{
                    String host=input.getText().toString().trim().replaceFirst("^https://","").replaceFirst("/$","");
                    if(host.matches("[a-zA-Z0-9.-]+(:[0-9]{1,5})?")) {
                        String url="https://"+host;
                        candidates.remove(url);
                        probe(url,host);
                    } else note("Check the kiosk address.");
                }).setNegativeButton("Cancel",null));
        });
        label(content,"Match the emojis in the bottom-right corner of the TV. Hold a paired kiosk to identify or forget it.",14,DIM);
        if(active) scan();
    }
    private void stopDiscovery() {
        if(discovery!=null) discovery.stop();
        discovery=null;
    }
    private void scan() {
        stopDiscovery();
        int round=++scanId;
        candidates.clear();
        visible.clear();
        names.clear();
        endpoints.clear();
        devices.removeAllViews();
        note("");
        scanStatus.setText("Searching the local network…");
        nextScan=SystemClock.elapsedRealtime()+30000;
        discovery=new Discovery(this,this::probe);
        discovery.start();
        SharedPreferences prefs=getSharedPreferences("session",MODE_PRIVATE);
        for(String key:prefs.getAll().keySet()) {
            if(!key.startsWith("paired:")) continue;
            String id=key.substring(7);
            String name=prefs.getString(key,"Kiosk");
            Button b=button(devices,name+"\nChecking connection…",false,()->note("Waiting for the kiosk to respond."));
            b.setOnLongClickListener(v->{if(!busy) forgetDevice(id,name);return true;});
            visible.put(id,b);
            String url=prefs.getString("url:"+id,"");
            if(!url.isEmpty()) probe(url,name);
        }
        ui.postDelayed(()->{
            if(!scanning || round!=scanId) return;
            for(Map.Entry<String,Button> e:visible.entrySet()) if(!endpoints.containsKey(e.getKey()))
                e.getValue().setText(prefs.getString("paired:"+e.getKey(),"Kiosk")+"\nOffline");
            if(endpoints.isEmpty()) scanStatus.setText("No kiosks online. Check Wi-Fi or try an address.");
        },6000);
    }
    private void forgetDevice(String id,String name) {
        reconnectId=null;
        confirm("Forget "+name+"?","This removes its pairing and session from this phone.",()->{
            KioskClient.unpair(this,id);
            search();
        });
    }
    private void probe(String url,String name) {
        if(!scanning || probes.isShutdown()) return;
        names.put(url,name);
        if(!candidates.add(url)) return;
        int round=scanId;
        probes.execute(()->{
            try {
                KioskClient client=KioskClient.inspect(getApplicationContext(),url);
                ui.post(()->{
                    if(!scanning || round!=scanId || isDestroyed()) return;
                    String id=client.id();
                    if(endpoints.containsKey(id)) return;
                    String title=names.get(url);
                    boolean paired=client.known();
                    endpoints.put(id,url);
                    Button b=visible.get(id);
                    if(b==null) {
                        b=button(devices,"",false,()->{});
                        visible.put(id,b);
                    }
                    b.setText(title+"\n"+(paired?"Paired":"Tap to pair")+"   ·   "+url.substring(8));
                    b.setGravity(Gravity.START|Gravity.CENTER_VERTICAL);
                    b.setPadding(dp(16),dp(14),dp(16),dp(14));
                    if(paired) b.setOnLongClickListener(v->{
                        if(!busy) {
                            reconnectId=null;
                            show(new AlertDialog.Builder(this).setTitle(title)
                                .setItems(new String[]{"Identify TV","Forget kiosk"},(d,i)->{
                                    if(i==0) match(client,url,title);
                                    else forgetDevice(id,title);
                                }).setNegativeButton("Cancel",null));
                        }
                        return true;
                    });
                    b.setOnClickListener(v->{
                        if(busy) return;
                        reconnectId=null;
                        if(paired) select(client,url,title);
                        else match(client,url,title);
                    });
                    int n=endpoints.size();
                    scanStatus.setText(n+(n==1?" kiosk online":" kiosks online"));
                    if(paired && id.equals(reconnectId)) select(client,url,title);
                });
            } catch(Exception e) {
                ui.post(()->{if(scanning && round==scanId) candidates.remove(url);});
            }
        });
    }
    private void match(KioskClient client,String address,String name) {
        if (busy) return;
        reconnectId=null;
        busy=true;
        note("Look at the bottom-right of the TV…");
        int stamp=generation;
        long started=SystemClock.elapsedRealtime();
        worker.execute(()->{
            try {
                JSONObject result=client.request(address,"pairing/start",json());
                String id=result.getString("id");
                String icons=client.emojis(result.getString("nonce"));
                long expires=started+Math.min(30000,result.getLong("ttl"));
                ui.post(()->{
                    if(stamp!=generation || isDestroyed()) return;
                    note("");
                    LinearLayout box=new LinearLayout(this);
                    box.setOrientation(LinearLayout.VERTICAL);
                    box.setPadding(dp(16),dp(8),dp(16),dp(4));
                    TextView emojis=label(box,icons,36,INK);
                    emojis.setGravity(Gravity.CENTER);
                    emojis.setHeight(dp(62));
                    emojis.setMaxLines(1);
                    emojis.setAutoSizeTextTypeUniformWithConfiguration(16,40,1,android.util.TypedValue.COMPLEX_UNIT_SP);
                    TextView hint=label(box,"",15,DIM);
                    hint.setGravity(Gravity.CENTER);
                    show(new AlertDialog.Builder(this).setTitle("Match the TV")
                        .setView(box).setNegativeButton("Cancel",(d,w)->finishMatch(client,address,name,id,false))
                        .setOnCancelListener(d->finishMatch(client,address,name,id,false))
                        .setPositiveButton("They match",(d,w)->finishMatch(client,address,name,id,true)));
                    AlertDialog prompt=dialog;
                    Runnable countdown=new Runnable() {
                        public void run() {
                            if(!prompt.isShowing() || stamp!=generation) return;
                            long left=expires-SystemClock.elapsedRealtime();
                            if(left<=0) {
                                prompt.dismiss();
                                busy=false;
                                note("Pairing expired. Try again.");
                                return;
                            }
                            hint.setText("Same emojis in the same order?\n"+((left+999)/1000)+" seconds left");
                            ui.postDelayed(this,300);
                        }
                    };
                    countdown.run();
                });
            } catch(Exception e) {
                ui.post(()->{
                    if(stamp!=generation || isDestroyed()) return;
                    busy=false;
                    note(e instanceof KioskClient.ApiError ? e.getMessage() : "Could not start pairing. Check the kiosk connection and software.");
                });
            }
        });
    }

    private void finishMatch(KioskClient client,String address,String name,String id,boolean confirm) {
        int stamp=generation;
        worker.execute(()->{
            try {
                client.request(address,"pairing/finish",json("id",id,"confirm",confirm));
                ui.post(()->{
                    if(stamp!=generation || isDestroyed()) return;
                    busy=false;
                    if(confirm && scanning) select(client,address,name);
                    else if(confirm) note("TV verified.");
                });
            } catch(Exception e) {
                ui.post(()->{
                    if(stamp!=generation || isDestroyed()) return;
                    busy=false;
                    if(confirm) note(e instanceof KioskClient.ApiError ? e.getMessage() : "Could not confirm pairing. Try again.");
                });
            }
        });
    }

    private void select(KioskClient client,String address,String name) {
        stopDiscovery();
        scanning=false;
        reconnectId=null;
        api=client;
        origin=address;
        kiosk=name;
        client.pair(name,address);
        clear();
        label(content,"Connecting to "+name+"…",20,MINT);
        button(content,"Choose another kiosk",false,this::search);
        request("auth/status",null,result->{
            if(result.optBoolean("authenticated")) connect();
            else login(result.optBoolean("setupRequired"));
        });
    }
    private void login(boolean setup) {
        timer=null;
        clear();
        label(content,kiosk,15,MINT);
        label(content,setup?"Create administrator":"Sign in",28,INK);
        label(content,"Use your kiosk account.",16,DIM);
        EditText username=field(content,"Username",InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        EditText password=field(content,"Password",InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_PASSWORD);
        button(content,setup?"Create account":"Sign in",true,()->{
            getSystemService(InputMethodManager.class).hideSoftInputFromWindow(password.getWindowToken(),0);
            request(setup?"auth/setup":"auth/login",json("username",username.getText().toString().trim(),
                "password",password.getText().toString()),r->{password.setText("");connect();});
        });
        button(content,"Switch kiosk",false,this::search);
    }
    private void connect() {
        clear();
        label(content,"Opening timer…",20,MINT);
        button(content,"Reconnect",false,this::search);
        request("state",null,r->{
            plans=r.optJSONArray("services");
            poll();
        });
    }
    private void poll() {
        polling=true;
        send("timer",null,true,this::update);
    }
    private void request(String path,JSONObject body,Consumer<JSONObject> callback) {
        if(busy) return;
        busy=true;
        generation++;
        polling=false;
        note("");
        send(path,body,false,callback);
    }
    private void send(String path,JSONObject body,boolean background,Consumer<JSONObject> callback) {
        int stamp=generation;
        String address=origin;
        KioskClient selected=api;
        worker.execute(()->{
            JSONObject result=null;
            Exception failure=null;
            try { result=selected.request(address,path,body); }
            catch(Exception e) { failure=e; }
            final JSONObject data=result;
            final Exception error=failure;
            ui.post(()->{
                if(stamp!=generation || isDestroyed()) return;
                busy=polling=false;
                nextPoll=SystemClock.elapsedRealtime()+800;
                if(error==null) { callback.accept(data); return; }
                if(error instanceof KioskClient.ApiError) {
                    if(((KioskClient.ApiError)error).status==401 && !path.startsWith("auth/")) {
                        if(dialog!=null) dialog.dismiss();
                        login(false);
                    }
                    note(error.getMessage());
                } else {
                    search(background && body==null ? selected.id() : null);
                    note(body==null?"Connection lost. Looking for the kiosk…":"Check the timer before retrying. The command was not confirmed.");
                }
            });
        });
    }
    private void command(String action,Object... args) {
        JSONObject body=json(args);
        try {
            body.put("action",action).put("revision",timer.optString("revision"))
                .put("indexAtClick",timer.optInt("index"));
        } catch(JSONException e) { return; }
        request("timer",body,this::update);
        if(action.equals("load")) note("Loading service…");
    }

    private void update(JSONObject data) {
        boolean redraw=timer==null || !data.optString("revision").equals(timer.optString("revision"))
                || timer.optInt("index")!=data.optInt("index");
        received=SystemClock.elapsedRealtime();
        timer=data;
        if(redraw) render();
        status.setText(data.optBoolean("connected")?"●  TV connected":"●  TV offline");
        status.setTextColor(data.optBoolean("connected")?MINT:GOLD);
        if(clock!=null) tick(received);
    }
    private static String duration(long seconds) {
        long n=Math.abs(seconds);
        return (seconds<0?"+":"")+(n>=3600?n/3600+":":"")
            +String.format(Locale.US,"%02d:%02d",(n/60)%60,n%60);
    }
    private void tick(long now) {
        boolean running=!timer.isNull("deadline");
        long ms=running?timer.optLong("deadline")-timer.optLong("now")-(now-received):timer.optLong("remaining");
        String text=duration((long)Math.ceil(ms/1000.0));
        if(!text.contentEquals(clock.getText())) clock.setText(text);
        int color=ms<0?RED:ms<=timer.optLong("warning")*1000?GOLD:INK;
        clock.setTextColor(color);
        phase.setTextColor(ms<0?RED:MINT);
        String mode=!running?"PAUSED":timer.isNull("schedule")?"MANUAL":"ON SCHEDULE";
        phase.setText(mode+(ms<0?"   ·   OVER TIME":""));
    }
    private void render() {
        int y=scroll.getScrollY();
        clear();
        LinearLayout header=row();
        label(header,kiosk.replace("Service Timer · ",""),20,INK);
        status=label(header,"",14,MINT);
        status.setGravity(Gravity.END);
        LinearLayout tools=row();
        button(tools,"Services",false,this::services);
        button(tools,"Settings",false,this::settings);
        button(tools,"Switch",false,this::search);
        JSONArray items=timer.optJSONArray("items");
        if(items==null) {
            center("Ready for a service",24,INK);
            center("Choose a saved plan or import one from Planning Center.",16,DIM);
            button(content,"Choose service",true,this::services);
            return;
        }
        int index=timer.optInt("index");
        boolean running=!timer.isNull("deadline");
        boolean automatic=!timer.isNull("schedule");
        center(timer.optString("name"),15,MINT);
        center(index<0?(items.optJSONObject(0).optBoolean("pre")?"Pre-service starts in":"Service starts in")
                :items.optJSONObject(index).optString("title"),25,INK);
        clock=center("00:00",78,INK);
        clock.setTypeface(Typeface.create("sans-serif-medium",Typeface.BOLD));
        clock.setFontFeatureSettings("tnum");
        clock.setMaxLines(1);
        clock.setAutoSizeTextTypeUniformWithConfiguration(24,88,2,android.util.TypedValue.COMPLEX_UNIT_SP);
        clock.setHeight(dp(105));
        phase=center("",13,MINT);
        if(timer.optBoolean("showNext")) for(int i=index+1;i<items.length();i++) {
            JSONObject item=items.optJSONObject(i);
            if(!automatic || item.optInt("seconds")>0) {
                center("Next  ·  "+item.optString("title"),16,DIM);
                break;
            }
        }
        LinearLayout play=row();
        button(play,"Back",false,index>0?()->command("jump","index",index-1):null);
        button(play,running?"Pause":"Start",true,()->command(running?"pause":"start"));
        button(play,"Next",false,index+1<items.length()?()->command("jump","index",index+1):null);
        LinearLayout adjust=row();
        button(adjust,"−1 min",false,()->command("adjust","seconds",-60));
        button(adjust,"Reset",false,index>=0?()->command("reset"):null);
        button(adjust,"+1 min",false,()->command("adjust","seconds",60));

        JSONArray times=timer.optJSONArray("times");
        if(times!=null && times.length()>0) {
            label(content,"Follow scheduled time",19,INK);
            label(content,automatic?"Manual controls leave the schedule.":"Choose a time to advance through timed items automatically.",14,DIM);
            SimpleDateFormat fmt=new SimpleDateFormat("EEE, MMM d   ·   h:mm a z",Locale.getDefault());
            for(int i=0;i<times.length();i++) {
                JSONObject t=times.optJSONObject(i);
                String id=t.optString("id"), when=t.optString("startsAt");
                try { when=fmt.format(Date.from(java.time.Instant.parse(when))); }
                catch(Exception ignored) {}
                final String name=t.optString("timeType")+"   ·   "+when;
                boolean selected=id.equals(timer.optString("schedule"));
                button(content,(selected?"✓  ":"")+name,selected,()->{
                    if(!selected) confirm("Follow schedule?",name+"\nThis replaces the current countdown.",
                        ()->command("schedule","timeId",id));
                });
            }
        }
        label(content,"Service order",20,INK);
        JSONArray starts=timer.optJSONArray("starts");
        SimpleDateFormat time=new SimpleDateFormat("h:mm:ss a",Locale.getDefault());
        for(int i=0;i<items.length();i++) {
            final int position=i;
            JSONObject item=items.optJSONObject(i);
            String title=(i+1)+".  "+item.optString("title");
            String sub=(item.optBoolean("pre")?"Pre-service   ·   ":"")
                    +(starts==null?"":time.format(new Date(starts.optLong(i)))+"   ·   ")
                    +(item.optInt("seconds")==0?"Untimed":duration(item.optLong("seconds")));
            Button b=button(content,title+"\n"+sub,index==i,()->{
                command("jump","index",position);
                scroll.scrollTo(0,0);
            });
            b.setGravity(Gravity.START|Gravity.CENTER_VERTICAL);
            b.setPadding(dp(16),dp(12),dp(16),dp(12));
        }
        scroll.post(()->scroll.scrollTo(0,y));
    }
    private void services() {
        request("state",null,s->{
            plans=s.optJSONArray("services");
            String[] choices=new String[plans.length()+1];
            for(int i=0;i<plans.length();i++) choices[i]=plans.optJSONObject(i).optString("name");
            choices[plans.length()]="+  Import from Planning Center";
            show(new AlertDialog.Builder(this).setTitle("Choose service").setItems(choices,(d,i)->{
                if(i==plans.length()) { importPlans(); return; }
                JSONObject plan=plans.optJSONObject(i);
                confirm("Load "+choices[i]+"?","The current countdown will be replaced. The first item will be paused.",
                    ()->command("load","id",plan.optString("id")));
            }).setNegativeButton("Cancel",null));
        });
    }
    private void importPlans() {
        request("pco/plans",null,r->{
            note("");
            ArrayList<String> labels=new ArrayList<>(), ids=new ArrayList<>();
            JSONArray groups=r.optJSONArray("groups");
            for(int g=0;g<groups.length();g++) {
                JSONArray types=groups.optJSONObject(g).optJSONArray("serviceTypes");
                for(int t=0;t<types.length();t++) {
                    JSONObject type=types.optJSONObject(t);
                    JSONArray rows=type.optJSONArray("plans");
                    for(int p=0;p<rows.length();p++) {
                        JSONObject plan=rows.optJSONObject(p);
                        if(plan.optBoolean("existing")) continue;
                        ids.add(plan.optString("id"));
                        labels.add(type.optString("name")+" · "+plan.optString("shortDates",plan.optString("sortDate")));
                    }
                }
            }
            if(labels.isEmpty()) { note("No new upcoming plans."); return; }
            show(new AlertDialog.Builder(this).setTitle("Import a plan")
                .setItems(labels.toArray(new String[0]),(d,i)->request("pco/import",
                    json("planIds",new JSONArray().put(ids.get(i))),result->services()))
                .setNegativeButton("Cancel",null));
        });
        note("Getting upcoming plans…");
    }
    private void settings() {
        String[] actions={"Display settings","Show on TV","Show idle screen","Switch kiosk","Sign out","Identify TV"};
        show(new AlertDialog.Builder(this).setTitle(kiosk).setItems(actions,(d,i)->{
            if(i==5) { match(api,origin,kiosk); return; }
            if(i==3) { search(); return; }
            if(i==4) { request("auth/logout",json(),r->login(false)); return; }
            if(timer.isNull("items")) { note("Choose a service first."); return; }
            if(i==1) command("display");
            if(i==2) confirm("Clear the timer?","The TV will return to the idle screen.",
                ()->request("deselect",json(),r->poll()));
            if(i!=0) return;
            LinearLayout panel=new LinearLayout(this);
            panel.setOrientation(LinearLayout.VERTICAL);
            panel.setPadding(dp(20),dp(10),dp(20),dp(10));
            label(panel,"Warning in seconds (0–3600)",15,DIM);
            EditText warning=field(panel,"60",InputType.TYPE_CLASS_NUMBER);
            warning.setText(timer.optString("warning"));
            CheckBox next=new CheckBox(this);
            next.setText("Show the next item");
            next.setChecked(timer.optBoolean("showNext"));
            panel.addView(next);
            show(new AlertDialog.Builder(this).setTitle("Display settings").setView(panel)
                .setPositiveButton("Save",(a,w)->{
                    String input=warning.getText().toString();
                    if(!input.matches("[0-9]{1,4}") || Integer.parseInt(input)>3600) {
                        note("Use a warning between 0 and 3600 seconds."); return;
                    }
                    command("settings","seconds",Integer.parseInt(input),"showNext",next.isChecked());
                }).setNegativeButton("Cancel",null));
        }).setNegativeButton("Close",null));
    }
}
