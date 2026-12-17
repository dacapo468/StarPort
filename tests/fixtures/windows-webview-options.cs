// ICoreWebView2EnvironmentOptions, in SDK vtable order. Only compiled into
// temporary test executables. No settings or arguments come from the caller.
[ComVisible(true), Guid("2FDE08A8-1E9A-4766-8C05-95A9CEB9D1C5"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IBrowserTestOptions
{
    string AdditionalBrowserArguments { [return: MarshalAs(UnmanagedType.LPWStr)] get; [param: MarshalAs(UnmanagedType.LPWStr)] set; }
    string Language { [return: MarshalAs(UnmanagedType.LPWStr)] get; [param: MarshalAs(UnmanagedType.LPWStr)] set; }
    string TargetCompatibleBrowserVersion { [return: MarshalAs(UnmanagedType.LPWStr)] get; [param: MarshalAs(UnmanagedType.LPWStr)] set; }
    bool AllowSingleSignOnUsingOSPrimaryAccount { get; set; }
}

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public sealed class BrowserTestOptions : IBrowserTestOptions
{
    public string AdditionalBrowserArguments { get; set; }
    public string Language { get; set; }
    public string TargetCompatibleBrowserVersion { get; set; }
    public bool AllowSingleSignOnUsingOSPrimaryAccount { get; set; }
    public BrowserTestOptions()
    {
        // The v1 interface requires a non-empty target version.
        TargetCompatibleBrowserVersion = "86.0.622.0";
        AdditionalBrowserArguments = "--remote-debugging-port=0 --disable-background-networking --mute-audio";
    }
}
