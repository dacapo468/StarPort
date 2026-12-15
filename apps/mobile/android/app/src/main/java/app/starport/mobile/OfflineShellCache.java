package app.starport.mobile;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.Map;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class OfflineShellCache {
    static final int MAX_ENTRY = 8 * 1024 * 1024;
    private static final long MAX_COMPUTER = 48L * 1024 * 1024;
    private static final Pattern DEPENDENCY=Pattern.compile("(?:src|href)=\"(/[^\"#]+?\\.(?:m?js|css)(?:\\?[^\"#]*)?)\"");
    private final File base;
    private final Map<String,Integer> revisions = new HashMap<>();
    private final Map<String,Map<String,Entry>> staged = new HashMap<>();

    static final class Entry {
        final String type, csp;
        final byte[] body;
        final long savedAt;
        Entry(String type,String csp,byte[] body,long savedAt) {
            this.type=type; this.csp=csp; this.body=body; this.savedAt=savedAt;
        }
    }

    OfflineShellCache(File filesDir) { base=new File(filesDir,"workbench-shell"); }

    static boolean eligible(String origin,String url,String method) {
        if (!"GET".equals(method)||!UrlPolicy.allowsResource(origin,url)||!UrlPolicy.sameOrigin(origin,url)) return false;
        URI uri=URI.create(url);
        String path=uri.getPath();
        if (path==null||uri.getFragment()!=null||!path.equals(uri.getRawPath())||path.contains("\\")||
            Arrays.stream(path.split("/")).anyMatch(part->part.equals("..")||part.equals("."))) return false;
        if ("/".equals(path)) return uri.getRawQuery()==null;
        return !path.startsWith("/api/")&&path.matches("/[A-Za-z0-9_./-]+\\.(?:js|mjs|css|png|jpe?g|gif|avif|webp|svg|ico|woff2?|ttf)");
    }

    static boolean cacheFirst(String url) {
        URI uri=URI.create(url);
        String path=uri.getPath(),query=uri.getQuery();
        // Revalidate the workbench logo, including when cached HTML references an older version.
        if ("/icon.svg".equals(path)) return false;
        return "/".equals(path)||path.startsWith("/assets/")||
            path.startsWith("/vendor/")||(query!=null&&Arrays.stream(query.split("&")).anyMatch(value->value.startsWith("v=")&&value.length()>2));
    }

    synchronized int revision(String computer) { return revisions.getOrDefault(computer,0); }

    private File directory(String computer) {
        if (!computer.matches("[A-Za-z0-9-]{1,64}")) throw new IllegalArgumentException("Invalid computer ID");
        return new File(base,computer);
    }

    private static String key(String url) {
        try {
            byte[] hash=MessageDigest.getInstance("SHA-256").digest(url.getBytes(StandardCharsets.UTF_8));
            StringBuilder result=new StringBuilder(64);
            for(byte value:hash)result.append(Character.forDigit((value&255)>>4,16)).append(Character.forDigit(value&15,16));
            return result.toString();
        } catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException(impossible); }
    }

    synchronized Entry read(String computer,String origin,String url) {
        if (!eligible(origin,url,"GET")) return null;
        File file=new File(directory(computer),key(url));
        try (DataInputStream data=new DataInputStream(new BufferedInputStream(Files.newInputStream(file.toPath())))) {
            long savedAt=data.readLong();
            String type=data.readUTF(),csp=data.readUTF();
            int length=data.readInt();
            if (length<0||length>MAX_ENTRY) return null;
            byte[] content=new byte[length];data.readFully(content);
            return new Entry(type,csp,content,savedAt);
        } catch (IOException error) { return null; }
    }

    synchronized void write(String computer,int version,String origin,String url,int status,Entry entry) {
        if (revision(computer)!=version||status!=200||!eligible(origin,url,"GET")||entry.body.length>MAX_ENTRY) return;
        boolean shell=url.equals(origin+"/");
        if (shell&&!entry.type.startsWith("text/html")||!shell&&(entry.type.contains("html")||
            !(entry.type.startsWith("image/")||entry.type.startsWith("font/")||entry.type.startsWith("text/css")||
                entry.type.contains("javascript")||entry.type.equals("application/octet-stream")))) return;
        if (shell) staged.computeIfAbsent(computer,unused->new HashMap<>()).put(origin,entry);
        else persist(computer,url,entry);
        Map<String,Entry> roots=staged.get(computer);
        Entry candidate=roots==null?null:roots.get(origin);
        if (candidate!=null&&missing(computer,origin,candidate).isEmpty()) {
            persist(computer,origin+"/",candidate);
            roots.remove(origin);
        }
    }

    synchronized List<String> missing(String computer,String origin,Entry entry) {
        Matcher matcher=DEPENDENCY.matcher(new String(entry.body,StandardCharsets.UTF_8));
        List<String> missing=new ArrayList<>();
        File folder=directory(computer);
        while(matcher.find()) {
            String target=origin+matcher.group(1);
            if (eligible(origin,target,"GET")&&!new File(folder,key(target)).isFile()) missing.add(target);
        }
        return missing;
    }

    private void persist(String computer,String url,Entry entry) {
        File folder=directory(computer),pending=null;
        try {
            Files.createDirectories(folder.toPath());
            pending=File.createTempFile("shell-",".tmp",folder);
            try (DataOutputStream data=new DataOutputStream(new BufferedOutputStream(Files.newOutputStream(pending.toPath())))) {
                data.writeLong(entry.savedAt);data.writeUTF(entry.type);data.writeUTF(entry.csp);
                data.writeInt(entry.body.length);data.write(entry.body);
            }
            Files.move(pending.toPath(),new File(folder,key(url)).toPath(),StandardCopyOption.REPLACE_EXISTING,StandardCopyOption.ATOMIC_MOVE);
            trim(folder);
        } catch (IOException ignored) {
            // The workspace can still use the network response if storage is full.
        } finally { if (pending!=null) pending.delete(); }
    }

    private static void trim(File folder) {
        File[] entries=folder.listFiles(File::isFile);
        if(entries==null)return;
        long total=Arrays.stream(entries).mapToLong(File::length).sum();
        Arrays.sort(entries,Comparator.comparingLong(File::lastModified));
        for(File item:entries) {
            if(total<=MAX_COMPUTER)break;
            long length=item.length();
            if(item.delete())total-=length;
        }
    }

    synchronized void clear(String computer) {
        revisions.put(computer,revision(computer)+1);
        staged.remove(computer);
        File folder=directory(computer);
        File[] files=folder.listFiles(File::isFile);
        if(files!=null)for(File file:files)file.delete();
        folder.delete();
    }
}
