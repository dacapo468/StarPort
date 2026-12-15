package app.starport.mobile;

import static org.junit.Assert.*;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import org.junit.Test;

public class EndpointProberTest {
    @Test public void pairedProbeUsesOneAuthenticatedRequestAndValidatesIdentity() throws Exception {
        try (ServerSocket server=new ServerSocket(0,2,InetAddress.getByName("127.0.0.1"));
             EndpointProber prober=new EndpointProber()) {
            FutureTask<Void> responder=new FutureTask<>(()->{
                for(int attempt=0;attempt<2;attempt++) {
                    try (Socket socket=server.accept()) {
                        BufferedReader input=new BufferedReader(new InputStreamReader(socket.getInputStream(),StandardCharsets.US_ASCII));
                        assertEquals("GET /api/mobile/status-probe HTTP/1.1",input.readLine());
                        boolean authorized=false;
                        for(String line;!(line=input.readLine()).isEmpty();) {
                            authorized|=line.equalsIgnoreCase("X-Starport-Device: paired-token");
                        }
                        assertTrue(authorized);
                        String body="{\"computerId\":\"expected\",\"online\":true}";
                        socket.getOutputStream().write(("HTTP/1.1 200 OK\r\nContent-Length: "+body.length()+
                            "\r\nConnection: close\r\n\r\n"+body).getBytes(StandardCharsets.UTF_8));
                    }
                }
                return null;
            });
            new Thread(responder,"status fixture").start();
            String origin="http://127.0.0.1:"+server.getLocalPort();
            assertEquals(origin,prober.find(Collections.singletonList(origin),"expected","paired-token").origin);
            assertThrows(java.io.IOException.class,()->prober.find(Collections.singletonList(origin),"other","paired-token"));
            responder.get(2,TimeUnit.SECONDS);
        }
    }
}
