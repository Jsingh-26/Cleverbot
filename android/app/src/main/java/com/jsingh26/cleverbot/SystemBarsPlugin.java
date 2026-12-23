package com.jsingh26.cleverbot;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Lets the web app keep the Android status/navigation bars in step with its theme. */
@CapacitorPlugin(name = "CleverbotSystemBars")
public class SystemBarsPlugin extends Plugin {
    @PluginMethod
    public void setTheme(PluginCall call) {
        boolean dark = !"light".equals(call.getString("theme", "dark"));
        getActivity().runOnUiThread(() -> MainActivity.applySystemBars(getActivity(), dark));
        call.resolve();
    }
}
