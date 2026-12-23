package com.paperboypaddy.servicetimer.wear

import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.google.android.gms.wearable.DataClient
import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.MessageClient
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import org.json.JSONObject
import java.util.Locale

class WatchActivity : Activity(), DataClient.OnDataChangedListener, MessageClient.OnMessageReceivedListener {
    private val handler = Handler(Looper.getMainLooper())
    private var snapshot: JSONObject? = null
    private var node: String? = null
    private var pending = false
    private var status = "Open Service Timer on your phone"
    private lateinit var header: TextView
    private lateinit var item: TextView
    private lateinit var clock: TextView
    private lateinit var next: TextView
    private lateinit var detail: TextView
    private lateinit var play: Button
    private lateinit var previous: Button
    private lateinit var forward: Button
    private lateinit var navigation: LinearLayout
    private val refresh = object: Runnable { override fun run() { render(); handler.postDelayed(this,500) } }
    private val paper = Color.rgb(246,247,255)
    private val accent = Color.rgb(171,180,255)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER_HORIZONTAL; setPadding(dp(22),dp(16),dp(22),dp(30)); setBackgroundColor(Color.rgb(12,14,23)) }
        fun label(size: Float, color: Int = paper) = TextView(this).apply { textSize=size; setTextColor(color); gravity=Gravity.CENTER; maxLines=2; content.addView(this,LinearLayout.LayoutParams(-1,-2)) }
        header=label(13f,accent); item=label(15f); clock=label(38f).apply { typeface=Typeface.MONOSPACE; setTypeface(typeface,Typeface.BOLD) }; next=label(12f); detail=label(11f,Color.rgb(165,172,198))
        val row = LinearLayout(this).apply { orientation=LinearLayout.HORIZONTAL; gravity=Gravity.CENTER }
        navigation = row
        fun control(label: String, action: String, parent: LinearLayout): Button = Button(this).apply {
            text=label; textSize=12f; isAllCaps=false; setTextColor(paper); minHeight=dp(42); minimumHeight=dp(42); minimumWidth=dp(46)
            background=GradientDrawable().apply { cornerRadius=dp(18).toFloat(); setColor(Color.rgb(40,46,68)) }
            setOnClickListener { send(if (action=="play") if (snapshot?.optBoolean("running")==true) "pause" else "start" else action) }
            parent.addView(this,LinearLayout.LayoutParams(if (parent===row) 0 else -1,dp(42),if(parent===row) 1f else 0f).apply{setMargins(dp(2),dp(3),dp(2),dp(3))})
        }
        play=control("Start","play",content); previous=control("Back","previous",row); forward=control("Next","next",row); content.addView(row,LinearLayout.LayoutParams(-1,-2))
        setContentView(ScrollView(this).apply { isFillViewport=true; setBackgroundColor(Color.rgb(12,14,23)); addView(content) })
        render()
    }
    override fun onStart() { super.onStart(); Wearable.getDataClient(this).addListener(this); Wearable.getMessageClient(this).addListener(this)
        Wearable.getDataClient(this).dataItems.addOnSuccessListener { items -> try { for(item in items){ if(item.uri.path=="/servicetimer/snapshot") receive(item.uri.host,DataMapItem.fromDataItem(item).dataMap.getString("payload")) } } finally { items.release() } }
        handler.post(refresh)
    }
    override fun onStop() { handler.removeCallbacksAndMessages(null); Wearable.getDataClient(this).removeListener(this); Wearable.getMessageClient(this).removeListener(this); super.onStop() }
    override fun onDataChanged(events:DataEventBuffer){try { for(event in events) if(event.type==DataEvent.TYPE_CHANGED && event.dataItem.uri.path=="/servicetimer/snapshot") receive(event.dataItem.uri.host,DataMapItem.fromDataItem(event.dataItem).dataMap.getString("payload")) } finally { events.release() }}
    private fun receive(source:String?,payload:String?) { runOnUiThread { node=source; snapshot=try { payload?.takeUnless{it=="null"}?.let{JSONObject(it)} }catch(_:Exception){null}; pending=false; status=if(snapshot==null) "Open Service Timer on your phone" else "Synced from phone"; render() } }
    override fun onMessageReceived(event:MessageEvent){ if(event.path!="/servicetimer/reply"||event.sourceNodeId!=node)return; runOnUiThread{ pending=false; val reply=try{JSONObject(String(event.data,Charsets.UTF_8))}catch(_:Exception){null}; status=if(reply?.optBoolean("ok")==true) "Command confirmed" else "Refresh on phone";render() } }
    private fun enabled():Boolean { val value=snapshot?:return false;return node!=null&&!pending&&value.optBoolean("controlsEnabled")&&!value.optBoolean("held")&&System.currentTimeMillis()-value.optLong("synchronizedAtMs")<=15000 }
    private fun send(action:String){val value=snapshot?:return;val phone=node?:return;if(!enabled())return;pending=true;status="Sending…";render();val payload=JSONObject().put("identity",value.optString("identity")).put("revision",value.optString("revision")).put("index",value.optInt("index")).put("action",action);Wearable.getMessageClient(this).sendMessage(phone,"/servicetimer/command",payload.toString().toByteArray()).addOnFailureListener{pending=false;status="Phone unavailable";render()};handler.postDelayed({if(pending){pending=false;status="Refresh on phone";render()}},5000)}
    private fun render(){val value=snapshot;header.text=value?.optString("kioskName")?:"SERVICE TIMER";item.text=value?.let { listOfNotNull(it.optString("title"), it.optString("timingMode").takeIf { mode -> mode.isNotBlank() }).joinToString("\n") }?:"No shared countdown";val running=value?.optBoolean("running")==true;val held=value?.optBoolean("held")==true
        val remaining=if(running&&value!=null) value.optLong("deadlineMs")-System.currentTimeMillis() else value?.optLong("remainingMs")?:0L
        val seconds=kotlin.math.abs(remaining)/1000;clock.text=if(value==null)"--:--" else (if(remaining<0)"+" else "")+String.format(Locale.ROOT,"%02d:%02d",seconds/60,seconds%60)
        clock.setTextColor(if(held||remaining<0)Color.rgb(255,145,156)else if(value!=null&&remaining<=value.optInt("warningSeconds",60)*1000L)Color.rgb(255,202,119)else paper)
        next.text=value?.optString("next")?.takeUnless{it.isEmpty()||it=="null"}?.let{"Next: $it"}?:""
        play.visibility = if(value == null) View.GONE else View.VISIBLE;navigation.visibility = play.visibility
        play.text=if(running)"Pause" else "Start";play.isEnabled=enabled();previous.isEnabled=enabled()&&(value?.optInt("index",0)?:0)>0;forward.isEnabled=enabled() && value != null && value.optInt("index")+1 < value.optInt("itemCount");detail.text=when{value==null->status;held->"Emergency hold";System.currentTimeMillis()-value.optLong("synchronizedAtMs")>15000->"Last synced · Open phone";!value.optBoolean("controlsEnabled")->"Open phone to control";else->status}}
    private fun dp(value:Int):Int=(value*resources.displayMetrics.density).toInt()
}
