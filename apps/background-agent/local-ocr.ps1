# Read one bounded, monochrome image from a private pipe. No files or console input.
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$ocr=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$bmp=[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Foundation,ContentType=WindowsRuntime]
$pixel=[Windows.Graphics.Imaging.BitmapPixelFormat,Windows.Foundation,ContentType=WindowsRuntime]::Gray8
$result=[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
# Prefer an installed simplified Chinese recognizer for mixed Han/Latin
# labels. No installation or changes to Windows language preferences.
$language=$ocr::AvailableRecognizerLanguages | Where-Object { $_.LanguageTag -like "zh-Hans*" } | Select-Object -First 1
if($language){$engine=$ocr::TryCreateFromLanguage($language)}else{$engine=$ocr::TryCreateFromUserProfileLanguages()}
if(!$engine){
 $first=$ocr::AvailableRecognizerLanguages | Select-Object -First 1
 if($first){$engine=$ocr::TryCreateFromLanguage($first)}
}
if(!$engine){throw 'No recognizer'}
$pipe=[IO.BinaryReader]::new([Console]::OpenStandardInput())
$w=$pipe.ReadInt32()
$h=$pipe.ReadInt32()
if ($w -lt 1 -or $w -gt 2880 -or $h -lt 1 -or $h -gt 2000) {throw 'Invalid dimensions'}
if (($w%2) -ne 0 -or ($h%2) -ne 0){throw 'Invalid dimensions'}
$call=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Length -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
function Read-OcrFrame([int]$w,[int]$h,[int]$factor) {
  $bytes=$pipe.ReadBytes($w*$h)
  if($bytes.Length -ne $w*$h){throw 'Incomplete frame'}
  $buffer=[System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::AsBuffer($bytes)
  $frame=$bmp::CreateCopyFromBuffer($buffer,$pixel,$w,$h)
  try {
   $op=$engine.RecognizeAsync($frame)
   $task=$call.MakeGenericMethod($result).Invoke($null,@($op))
   $answer=$task.GetAwaiter().GetResult()
   $count=0
   $limited=$false
   $lines=@(foreach($row in $answer.Lines){
     $parts=@($row.Words)
     if($count+$parts.Length -gt 1536){$limited=$true;break}
     $words=@(foreach($word in $parts){
       $count++
       $b=$word.BoundingRect
       ,@($word.Text,($b.X*$factor),($b.Y*$factor),($b.Width*$factor),($b.Height*$factor))
     })
     if($words.Length -gt 0){,$words}
   })
   return @{language=$engine.RecognizerLanguage.LanguageTag;angle=$answer.TextAngle;rows=$lines;truncated=$limited;words=$count}
  }finally{$frame.Dispose()}
}
# Both resolutions come from the same accepted JPEG. Keep one complete
# recognition, never combine labels from disagreeing results.
$large=Read-OcrFrame $w $h 1
$native=Read-OcrFrame ($w/2) ($h/2) 2
$selected=$large
if ($large.words -eq 0 -or ($native.words -gt 0 -and
    ([Math]::Abs([double]$large.angle) -gt 8 -or
     ($large.words -lt 16 -and $native.words -ge $large.words -and
      [Math]::Abs([double]$native.angle) -le [Math]::Abs([double]$large.angle))))){
  $selected=$native
}
$stripWidth=$pipe.ReadInt32()
$stripHeight=$pipe.ReadInt32()
$compact=$null
if ($stripWidth -ge 1 -and $stripWidth -le 2048 -and $stripHeight -ge 1 -and $stripHeight -le 160){
 $compact=Read-OcrFrame $stripWidth $stripHeight 1
}
[Console]::Write((ConvertTo-Json -InputObject @{page=$selected;compact=$compact} -Depth 7 -Compress))
