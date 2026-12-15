package app.starport.mobile;

import static android.net.NetworkCapabilities.*;
import static app.starport.mobile.NetworkRouteFingerprint.changed;
import static org.junit.Assert.*;
import java.util.Arrays;
import org.junit.Test;

public class NetworkRouteFingerprintTest {
    private static NetworkRouteFingerprint route(long handle, int transport, int... capabilities) {
        return NetworkRouteFingerprint.capture(handle, candidate -> candidate == transport,
            candidate -> Arrays.stream(capabilities).anyMatch(flag -> flag == candidate));
    }

    private static NetworkRouteFingerprint wifi(long handle, int... extras) {
        int[] capabilities = Arrays.copyOf(extras, extras.length + 3);
        capabilities[extras.length] = NET_CAPABILITY_INTERNET;
        capabilities[extras.length + 1] = NET_CAPABILITY_VALIDATED;
        capabilities[extras.length + 2] = NET_CAPABILITY_NOT_VPN;
        return route(handle, TRANSPORT_WIFI, capabilities);
    }

    @Test public void replayingTheRegistrationBaselineDoesNotScheduleRecovery() {
        assertFalse(changed(wifi(10), wifi(10)));
        assertFalse(changed(NetworkRouteFingerprint.pending(10), wifi(10)));
        assertFalse(changed(null, null));
    }

    @Test public void ignoresSignalBandwidthAndOtherNonRoutingChanges() {
        // On the same Wi-Fi network, signal and bandwidth updates leave the projected flags alone.
        NetworkRouteFingerprint before = wifi(10, NET_CAPABILITY_NOT_CONGESTED);
        NetworkRouteFingerprint after = wifi(10, NET_CAPABILITY_NOT_METERED);
        assertFalse(changed(before, after));
    }

    @Test public void detectsVpnAndDefaultNetworkOrTransportChanges() {
        NetworkRouteFingerprint wifi = wifi(10);
        NetworkRouteFingerprint vpn = route(10, TRANSPORT_VPN, NET_CAPABILITY_INTERNET, NET_CAPABILITY_VALIDATED);
        assertTrue(changed(wifi, vpn));
        assertTrue(changed(vpn, wifi));
        assertTrue(changed(wifi, wifi(11)));
        assertTrue(changed(wifi, route(10, TRANSPORT_CELLULAR,
            NET_CAPABILITY_INTERNET, NET_CAPABILITY_VALIDATED, NET_CAPABILITY_NOT_VPN)));
        assertTrue(changed(wifi, route(10, TRANSPORT_ETHERNET,
            NET_CAPABILITY_INTERNET, NET_CAPABILITY_VALIDATED, NET_CAPABILITY_NOT_VPN)));
    }

    @Test public void detectsLossRestorationAndInternetValidationChanges() {
        NetworkRouteFingerprint wifi = wifi(10);
        assertTrue(changed(wifi, null));
        assertTrue(changed(null, NetworkRouteFingerprint.pending(10)));
        assertTrue(changed(wifi, route(10, TRANSPORT_WIFI, NET_CAPABILITY_INTERNET, NET_CAPABILITY_NOT_VPN)));
        assertTrue(changed(wifi, route(10, TRANSPORT_WIFI, NET_CAPABILITY_VALIDATED, NET_CAPABILITY_NOT_VPN)));
        assertTrue(changed(wifi, route(10, TRANSPORT_WIFI, NET_CAPABILITY_INTERNET, NET_CAPABILITY_VALIDATED)));
    }
}
