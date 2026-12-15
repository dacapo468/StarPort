package app.starport.mobile;

import static android.net.NetworkCapabilities.*;
import java.util.function.IntPredicate;

final class NetworkRouteFingerprint {
    private static final int UNKNOWN = -1;
    private static final int[] TRANSPORTS = {
        TRANSPORT_VPN, TRANSPORT_WIFI, TRANSPORT_CELLULAR, TRANSPORT_ETHERNET
    };
    private static final int[] CAPABILITIES = {
        NET_CAPABILITY_INTERNET, NET_CAPABILITY_VALIDATED, NET_CAPABILITY_NOT_VPN
    };

    private final long handle;
    private final int transports, capabilities;

    private NetworkRouteFingerprint(long handle, int transports, int capabilities) {
        this.handle = handle;
        this.transports = transports;
        this.capabilities = capabilities;
    }

    static NetworkRouteFingerprint pending(long handle) {
        return new NetworkRouteFingerprint(handle, UNKNOWN, UNKNOWN);
    }

    static NetworkRouteFingerprint capture(long handle, IntPredicate hasTransport, IntPredicate hasCapability) {
        return new NetworkRouteFingerprint(handle, mask(TRANSPORTS, hasTransport), mask(CAPABILITIES, hasCapability));
    }

    private static int mask(int[] flags, IntPredicate present) {
        int mask = 0;
        for (int flag : flags) if (present.test(flag)) mask |= 1 << flag;
        return mask;
    }

    boolean matches(long network) { return handle == network; }

    static boolean changed(NetworkRouteFingerprint before, NetworkRouteFingerprint after) {
        if (before == null || after == null) return before != after;
        if (!before.matches(after.handle)) return true;
        if (before.capabilities == UNKNOWN || after.capabilities == UNKNOWN) return false;
        return before.transports != after.transports || before.capabilities != after.capabilities;
    }
}
