using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using Microsoft.Win32;

internal static class TaskbarPin
{
    internal const string AppId = "StarPort.Desktop";
    const string InstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\{2210CAA7-3F6C-44F9-94EA-51E20F566D72}_is1";
    const string LafKey = @"SOFTWARE\Microsoft\Windows\CurrentVersion\AppModel\LimitedAccessFeatures\com.microsoft.windows.taskbar.pin";
    const string LafSeed = "4096B239A7295B635C090E647E867B5707DA6AB6CB78340B01FE4E0C8F4953D4";
    const string RuntimeClass = "Windows.UI.Shell.TaskbarManager";

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern int SetCurrentProcessExplicitAppUserModelID(string appId);
    [DllImport("combase.dll")]
    static extern int RoInitialize(int type);
    [DllImport("combase.dll")]
    static extern void RoUninitialize();
    [DllImport("combase.dll", CharSet = CharSet.Unicode)]
    static extern int WindowsCreateString(string text, uint length, out IntPtr handle);
    [DllImport("combase.dll")]
    static extern int WindowsDeleteString(IntPtr handle);
    [DllImport("combase.dll")]
    static extern int RoGetActivationFactory(IntPtr name, ref Guid iid, out IntPtr factory);

    internal static bool RegisterInstalledApp(string root)
    {
        try
        {
            return root != null && IsRegisteredInstall(root, Registry.GetValue(
                @"HKEY_CURRENT_USER\" + InstallKey, "Inno Setup: App Path", null) as string) &&
                SetCurrentProcessExplicitAppUserModelID(AppId) >= 0;
        }
        catch (Exception error)
        {
            Trace.WriteLine(error);
            return false;
        }
    }

    static bool IsRegisteredInstall(string root, string installed)
    {
        // The Start menu shortcut with this AppId must point to the stable launcher, not the running copy.
        return !String.IsNullOrWhiteSpace(installed) &&
            String.Equals(Path.GetFullPath(root).TrimEnd('\\'), Path.GetFullPath(installed).TrimEnd('\\'),
                StringComparison.OrdinalIgnoreCase) &&
            File.Exists(Path.Combine(root, "starport-release.json")) &&
            File.Exists(Path.Combine(root, "StarPort.exe"));
    }

    static bool DesktopSupported()
    {
        Marshal.ThrowExceptionForHR(RoInitialize(1)); // Called on an MTA worker.
        try
        {
            IntPtr name, factory;
            Marshal.ThrowExceptionForHR(WindowsCreateString(RuntimeClass, (uint)RuntimeClass.Length, out name));
            try
            {
                // ITaskbarManagerDesktopAppSupportStatics, the desktop support marker.
                var iid = new Guid("cdfefd63-e879-4134-b9a7-8283f05f9480");
                if (RoGetActivationFactory(name, ref iid, out factory) < 0) return false;
                Marshal.Release(factory);
                return true;
            }
            finally { WindowsDeleteString(name); }
        }
        finally { RoUninitialize(); }
    }

    static bool RequiresLafToken()
    {
        using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
        using (var key = machine.OpenSubKey(LafKey))
        {
            object value = key == null ? null : key.GetValue(LafSeed);
            return value is int && (int)value != 0;
        }
    }

    // Resolve the system WinRT metadata at runtime so the Framework build needs no Windows SDK.
    static Task<bool> InvokeAsync(Type type, object manager, string method)
    {
        var operation = type.GetMethod(method).Invoke(manager, null);
        var asTask = typeof(System.WindowsRuntimeSystemExtensions).GetMethods().Single(candidate =>
            candidate.Name == "AsTask" && candidate.IsGenericMethodDefinition &&
            candidate.GetParameters().Length == 1 &&
            candidate.GetParameters()[0].ParameterType.Name == "IAsyncOperation`1");
        return (Task<bool>)asTask.MakeGenericMethod(typeof(bool)).Invoke(null, new[] { operation });
    }

    internal static async Task<string> Run(bool request, Func<bool> canRequest)
    {
        try
        {
            var manager = await Task.Run(() => {
                if (!DesktopSupported()) return null;
                var type = Type.GetType(RuntimeClass + ", Windows.UI.Shell, ContentType=WindowsRuntime", false);
                return type == null ? null : Tuple.Create(type, type.GetMethod("GetDefault").Invoke(null, null));
            });
            if (manager == null || manager.Item2 == null) return "manual";
            var api = manager.Item1;
            var instance = manager.Item2;
            if (await InvokeAsync(api, instance, "IsCurrentAppPinnedAsync")) return "pinned";
            // IsPinningAllowed makes a synchronous call to Explorer. Keep it off the UI thread.
            if (!await Task.Run(() => !RequiresLafToken() &&
                (bool)api.GetProperty("IsPinningAllowed").GetValue(instance))) return "manual";
            if (!request || !canRequest()) return "ready";
            // Resume on WinForms' foreground UI thread to let Windows ask for consent.
            return await InvokeAsync(api, instance, "RequestPinCurrentAppAsync") ? "pinned" : "manual";
        }
        catch (Exception error)
        {
            Trace.WriteLine(error);
            return "manual";
        }
    }
}
