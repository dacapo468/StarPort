# Read base64 UTF-8 JSON on stdin. Paths are data, never PowerShell source.
$ErrorActionPreference = 'Stop'
$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
if ($request.action -cnotin @('write', 'sequence')) { throw 'Unsupported clipboard action' }
if ($request.action -eq 'write') {
    if ($request.paths -isnot [array] -or $request.paths.Count -lt 1 -or $request.paths.Count -gt 16) { throw 'Invalid clipboard paths' }
    foreach ($path in $request.paths) {
        if ($path -isnot [string] -or -not [IO.Path]::IsPathRooted($path) -or
            (-not [IO.File]::Exists($path) -and -not [IO.Directory]::Exists($path))) { throw 'Invalid clipboard path' }
    }
    if ($null -ne $request.image -and ($request.paths.Count -ne 1 -or $request.image.path -cne $request.paths[0])) {
        throw 'Invalid clipboard image'
    }
}

Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class StarportClipboard {
    [DllImport("user32.dll")]
    public static extern uint GetClipboardSequenceNumber();
}
'@
if ($request.action -eq 'sequence') {
    @{ sequence = [StarportClipboard]::GetClipboardSequenceNumber() } | ConvertTo-Json -Compress
    exit
}
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$data = New-Object Windows.Forms.DataObject
$paths = New-Object Collections.Specialized.StringCollection
$paths.AddRange([string[]]$request.paths)
$data.SetFileDropList($paths)
$dropEffect = [IO.MemoryStream]::new([byte[]]@(1, 0, 0, 0))
$data.SetData('Preferred DropEffect', $false, $dropEffect)
$bitmap = $null
$png = $null
$hasImage = $false
try {
    if ($null -ne $request.image) {
        try {
            $original = [Drawing.Image]::FromFile($request.image.path)
            try { $bitmap = [Drawing.Bitmap]::new($original) }
            finally { $original.Dispose() }
            if ($request.image.mime -eq 'image/png') {
                $png = [IO.MemoryStream]::new([IO.File]::ReadAllBytes($request.image.path))
            } else {
                $png = [IO.MemoryStream]::new()
                $bitmap.Save($png, [Drawing.Imaging.ImageFormat]::Png)
                $png.Position = 0
            }
            $hasImage = $true
        } catch {
            # GDI+ may not decode the source (for example WebP). FileDrop still works.
        }
        if ($hasImage) {
            $data.SetImage($bitmap)
            $data.SetData('PNG', $false, $png)
        }
    }
    # copy=true flushes the OLE data before the helper exits and before sampling the sequence.
    [Windows.Forms.Clipboard]::SetDataObject($data, $true, 10, 40)
    @{ sequence = [StarportClipboard]::GetClipboardSequenceNumber(); hasImage = $hasImage } | ConvertTo-Json -Compress
} finally {
    if ($null -ne $bitmap) { $bitmap.Dispose() }
    if ($null -ne $png) { $png.Dispose() }
    $dropEffect.Dispose()
}
