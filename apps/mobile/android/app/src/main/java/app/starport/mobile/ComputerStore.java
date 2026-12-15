package app.starport.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class ComputerStore {
    static final class Computer {
        final String computerId, computerName, deviceId, deviceToken;
        final List<String> urls;
        String alias, activeUrl;
        long lastUsedAt;

        Computer(String id, String name, String alias, List<String> urls, String activeUrl, String deviceId,
                String deviceToken, long lastUsedAt) {
            this.computerId = id;
            this.computerName = name;
            this.alias = alias;
            this.urls = new ArrayList<>(urls);
            this.activeUrl = activeUrl;
            this.deviceId = deviceId;
            this.deviceToken = deviceToken;
            this.lastUsedAt = lastUsedAt;
        }

        String label() { return alias.isEmpty() ? computerName : alias; }

        JSONObject encode() throws JSONException {
            return new JSONObject().put("computerId",computerId).put("computerName",computerName)
                .put("alias",alias).put("urls",new JSONArray(urls)).put("activeUrl",activeUrl)
                .put("deviceId",deviceId).put("deviceToken",deviceToken).put("lastUsedAt",lastUsedAt);
        }

        static Computer decode(JSONObject source) throws JSONException {
            List<String> urls = PairingLink.urls(source.getJSONArray("urls"));
            String id = source.getString("computerId");
            String token = source.getString("deviceToken");
            if (urls.isEmpty() || !id.matches("[A-Za-z0-9-]{1,64}") || !token.matches("sp_dev_[A-Za-z0-9_-]{43}")) {
                throw new JSONException("Invalid computer");
            }
            String active = source.optString("activeUrl");
            return new Computer(id,source.getString("computerName"),source.optString("alias"),urls,
                urls.contains(active) ? active : urls.get(0),source.getString("deviceId"),token,source.optLong("lastUsedAt"));
        }

        static Computer paired(JSONObject response, String origin, List<String> alternatives) throws JSONException {
            LinkedHashSet<String> urls = new LinkedHashSet<>();
            urls.add(origin);
            urls.addAll(alternatives);
            urls.addAll(PairingLink.urls(response.optJSONArray("urls")));
            return decode(new JSONObject().put("computerId",response.getString("computerId"))
                .put("computerName",response.getString("computerName")).put("deviceId",response.getString("deviceId"))
                .put("deviceToken",response.getString("deviceToken")).put("urls",new JSONArray(new ArrayList<>(urls)))
                .put("activeUrl",origin).put("lastUsedAt",System.currentTimeMillis()));
        }
    }

    private final SharedPreferences prefs;
    ComputerStore(Context context) { this(context.getSharedPreferences("direct-computers",Context.MODE_PRIVATE)); }
    ComputerStore(SharedPreferences prefs) { this.prefs=prefs; }

    void syncUrls(Computer computer, EndpointProber.Endpoint endpoint) {
        List<String> urls=PairingLink.statusUrls(computer.urls,endpoint.origin,endpoint.status);
        if (computer.urls.equals(urls)) return;
        computer.urls.clear();
        computer.urls.addAll(urls);
        save(computer,false);
    }

    List<Computer> all() {
        List<Computer> computers = new ArrayList<>();
        try {
            JSONArray data = new JSONArray(prefs.getString("computers","[]"));
            for (int i=0;i<data.length();i++) {
                try { computers.add(Computer.decode(data.getJSONObject(i))); }
                catch (JSONException ignored) { /* Leave other saved computers available. */ }
            }
        } catch (JSONException ignored) {}
        String selected = prefs.getString("selected","");
        computers.sort((a,b) -> {
            if (a.computerId.equals(selected)) return b.computerId.equals(selected) ? 0 : -1;
            if (b.computerId.equals(selected)) return 1;
            return Long.compare(b.lastUsedAt,a.lastUsedAt);
        });
        return computers;
    }

    void save(Computer computer, boolean select) {
        List<Computer> values = all();
        values.removeIf(item -> item.computerId.equals(computer.computerId));
        values.add(computer);
        persist(values,select ? computer.computerId : prefs.getString("selected",""));
    }

    void remove(Computer computer) {
        List<Computer> values = all();
        values.removeIf(item -> item.computerId.equals(computer.computerId));
        String selected = prefs.getString("selected","");
        persist(values,selected.equals(computer.computerId) ? "" : selected);
    }

    private void persist(List<Computer> computers,String selected) {
        JSONArray data = new JSONArray();
        for (Computer computer : computers) {
            try { data.put(computer.encode()); }
            catch (JSONException error) { throw new IllegalStateException(error); }
        }
        prefs.edit().putString("computers",data.toString()).putString("selected",selected).apply();
    }
}
