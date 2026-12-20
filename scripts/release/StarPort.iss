#define StarPortAppId "{2210CAA7-3F6C-44F9-94EA-51E20F566D72}"

[Setup]
AppId={{#StarPortAppId}
AppName=Starport
AppVersion={#AppVersion}
AppPublisher=Starport
DefaultDirName={localappdata}\Programs\StarPort
DisableDirPage=no
DefaultGroupName=StarPort
; Keep Inno's /GROUP and previous folder handling. ShouldSkipPage hides the UI.
DisableProgramGroupPage=no
DisableReadyPage=yes
DisableWelcomePage=yes
UninstallDisplayName=StarPort
UninstallDisplayIcon={app}\StarPort.exe
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=no
RestartApplications=no
ChangesAssociations=yes
Compression=lzma2
SolidCompression=yes
; Native light controls keep the focused language selection white with dark text.
WizardStyle=modern dynamic windows11 excludelightcontrols hidebevels
WizardSizePercent=110,100
WizardBackColor=#faf9f7
WizardBackColorDynamicDark=#0c0f13
WizardBackImageFile={#Artwork}\clear-sky.png
WizardBackImageFileDynamicDark={#Artwork}\deep-space.png
WizardImageFile=
WizardImageFileDynamicDark=
WizardSmallImageFileDynamicDark=..\..\public\assets\starport-desktop-azure-preview.png
WizardSmallImageFile=..\..\public\assets\starport-desktop-azure-preview.png
ShowLanguageDialog=yes
LanguageDetectionMethod=none
UsePreviousLanguage=no
SetupIconFile=..\..\public\assets\starport-desktop-azure.ico

[Languages]
Name: en; MessagesFile: compiler:Default.isl
Name: zh; MessagesFile: "{#ChineseMessages}"

[LangOptions]
; The initial language picker must render both names before a language is chosen.
DialogFontName=Microsoft YaHei UI
WelcomeFontName=Microsoft YaHei UI
DialogFontSize=10

[Messages]
en.SetupWindowTitle=StarPort Setup
zh.SetupWindowTitle=安装星港 StarPort
en.WizardSelectDir=StarPort
zh.WizardSelectDir=星港  StarPort
en.SelectDirDesc=Version {#AppVersion}
zh.SelectDirDesc=版本 {#AppVersion}
en.SelectDirBrowseLabel=Install location
zh.SelectDirBrowseLabel=安装位置
en.ButtonWizardBrowse=Change…
zh.ButtonWizardBrowse=更改…
en.ButtonNext=Install
zh.ButtonNext=安装
en.WizardInstalling=Installing StarPort
zh.WizardInstalling=正在安装星港
en.InstallingLabel=Version {#AppVersion}
zh.InstallingLabel=版本 {#AppVersion}
en.FinishedHeadingLabel=StarPort is ready
zh.FinishedHeadingLabel=星港已就绪
ClickFinish=

[CustomMessages]
en.InstalledWithDesktop=Installation is complete. You can open StarPort anytime from your desktop or the Start menu.
zh.InstalledWithDesktop=安装已完成，之后可随时从桌面或开始菜单打开。
en.InstalledStartMenu=Installation is complete. You can open StarPort anytime from the Start menu.
zh.InstalledStartMenu=安装已完成，之后可随时从开始菜单打开。
en.UpdatedWithDesktop=StarPort has been updated. You can open StarPort anytime from your desktop or the Start menu.
zh.UpdatedWithDesktop=更新已完成，之后可随时从桌面或开始菜单打开。
en.UpdatedStartMenu=StarPort has been updated. You can open StarPort anytime from the Start menu.
zh.UpdatedStartMenu=更新已完成，之后可随时从开始菜单打开。
en.PathTooLong=The installation path is too long. Choose a folder with a path of at most {#MaxDirLength} characters.
zh.PathTooLong=安装路径过长。请选择更短的目录，完整路径不能超过 {#MaxDirLength} 个字符。
en.Update=Update
zh.Update=更新
en.Open=Launch StarPort
zh.Open=启动星港
en.Desktop=Create a desktop shortcut
zh.Desktop=创建桌面快捷方式
en.StartStarPort=Launch StarPort after installation
zh.StartStarPort=安装后启动星港
en.WaitForStarPort=Starport could not close safely. Wait for conversations and workflows to finish, close any Starport windows, and try again.
zh.WaitForStarPort=星港暂时无法安全退出。请等待对话和工作流结束，关闭星港窗口，然后重试。
en.InvalidInstallation=The previous StarPort installation record is invalid or unavailable. Restore the original installation or remove it before trying again.
zh.InvalidInstallation=星港的安装记录无效或无法读取。请恢复原安装，或卸载后再试。
en.InstallInProgress=Another StarPort installation or uninstall is in progress. Close it and try again.
zh.InstallInProgress=另一个星港安装或卸载正在进行。请关闭后重试。
en.Purge=Also delete Starport user data, including conversations, projects, and settings?
zh.Purge=同时删除星港的用户数据（包括对话、项目和设置）？
en.PurgeFailure=Starport could not delete user data. Uninstall has been canceled.
zh.PurgeFailure=星港未能删除用户数据，已取消卸载。
en.MigrationFailure=StarPort could not preserve your plugins and artwork. Your previous app is still installed. Check free space and repair the original installation before retrying.
zh.MigrationFailure=未能完整保留插件和美术资源，旧版应用仍在。请检查可用空间，或用原版本安装包修复后重试。

[Tasks]
Name: desktop; Description: "{cm:Desktop}"

[Files]
Source: "..\workshop-migrate.mjs"; Flags: dontcopy
Source: "..\..\src\workshop\legacy.json"; Flags: dontcopy
; Pre-0.4 launchers cannot close the dedicated Edge fallback. Reuse the
; incoming native host in Setup's private directory before any file changes.
Source: "{#Payload}\StarPort.exe"; DestName: "StarPortUpgrade.exe"; Flags: dontcopy
Source: "{#Payload}\starport-release.json"; Flags: dontcopy
Source: "{#Payload}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[UninstallDelete]
Type: files; Name: "{app}\starport-workshop-local.txt"

[InstallDelete]
; Retire only the alternate portraits shipped as full-size WebP in 0.4.0.
Type: files; Name: "{app}\first-view\portrait-chatgpt.webp"
Type: files; Name: "{app}\first-view\portrait-chatgpt-apprentice-girl.webp"
Type: files; Name: "{app}\first-view\portrait-chatgpt-apprentice-chibi.webp"
Type: files; Name: "{app}\first-view\portrait-gemini.webp"
Type: files; Name: "{app}\first-view\portrait-gemini-apprentice-girl.webp"
Type: files; Name: "{app}\first-view\portrait-gemini-apprentice-chibi.webp"
Type: files; Name: "{app}\first-view\portrait-claude-apprentice-girl.webp"
Type: files; Name: "{app}\first-view\portrait-claude-apprentice-chibi.webp"
Type: files; Name: "{app}\first-view\portrait-deepseek.webp"
Type: files; Name: "{app}\first-view\portrait-deepseek-apprentice-girl.webp"
Type: files; Name: "{app}\first-view\portrait-deepseek-apprentice-chibi.webp"
Type: files; Name: "{app}\first-view\portrait-kimi-apprentice-girl.webp"
Type: files; Name: "{app}\first-view\portrait-kimi-apprentice-chibi.webp"
Type: files; Name: "{app}\first-view\portrait-glm.webp"
Type: files; Name: "{app}\first-view\portrait-glm-apprentice-girl.webp"
Type: files; Name: "{app}\first-view\portrait-glm-apprentice-chibi.webp"
Type: files; Name: "{app}\first-view\portrait-glm-apprentice-fox-girl.webp"
Type: files; Name: "{app}\first-view\portrait-glm-apprentice-fox-chibi.webp"
Type: files; Name: "{app}\first-view\portrait-qwen-apprentice-girl.webp"
Type: files; Name: "{app}\first-view\portrait-qwen-apprentice-chibi.webp"
Type: files; Name: "{app}\first-view\portrait-grok-apprentice-girl.webp"
Type: files; Name: "{app}\first-view\portrait-grok-apprentice-chibi.webp"
Type: files; Name: "{app}\first-view\portrait-minimax.webp"
Type: files; Name: "{app}\first-view\portrait-minimax-apprentice-girl.webp"
Type: files; Name: "{app}\first-view\portrait-minimax-apprentice-chibi.webp"
Type: files; Name: "{app}\public\assets\starport-desktop-classic.ico"
Type: files; Name: "{app}\public\assets\starport-desktop-classic-preview.png"
Type: files; Name: "{app}\public\assets\starport-desktop-v1.ico"
Type: files; Name: "{app}\public\assets\starport-desktop-v2.ico"
Type: files; Name: "{app}\public\assets\starport-desktop-v2.png"
Type: files; Name: "{app}\public\assets\starport-desktop-v2-preview.png"
Type: files; Name: "{app}\public\assets\starport-desktop.png"
Type: files; Name: "{app}\public\assets\starport-desktop-preview.png"

[Icons]
Name: "{group}\StarPort"; Filename: "{app}\StarPort.exe"; WorkingDir: "{app}"; AppUserModelID: StarPort.Desktop
Name: "{autodesktop}\StarPort"; Filename: "{app}\StarPort.exe"; WorkingDir: "{app}"; AppUserModelID: StarPort.Desktop; Tasks: desktop

[Run]
Filename: "{app}\StarPort.exe"; Description: "{cm:StartStarPort}"; Flags: postinstall nowait skipifsilent; Check: LaunchRequested

[Code]
const
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{#StarPortAppId}_is1';
  InstallerMutex = 'Global\StarPort.Setup.{#StarPortAppId}';
  ERROR_FILE_NOT_FOUND = 2;
  ERROR_ALREADY_EXISTS = 183;
  KEY_QUERY_VALUE = $0001;

var
  PreviousAppDir: String;
  DesktopOption, LaunchOption: TNewCheckBox;

function CreateInstallerMutex(Attributes: LongWord; InitialOwner: Boolean; Name: String): THandle;
  external 'CreateMutexW@kernel32.dll stdcall';
function CloseHandle(Handle: THandle): Boolean;
  external 'CloseHandle@kernel32.dll stdcall';
function OpenInstallRecord(Root: LongWord; Key: String; Options, Access: LongWord; var Handle: THandle): Longint;
  external 'RegOpenKeyExW@advapi32.dll stdcall';
function CloseInstallRecord(Handle: THandle): Longint;
  external 'RegCloseKey@advapi32.dll stdcall';

function ReportInstallerError(MessageName: String): Boolean;
begin
  Log(MessageName);
  SuppressibleMsgBox(CustomMessage(MessageName), mbError, MB_OK, IDOK);
  Result := False;
end;

function LockInstaller(): Boolean;
var
  Handle: THandle;
begin
  // A successful handle stays open until this process exits.
  Handle := CreateInstallerMutex(0, False, InstallerMutex);
  Result := (Handle <> 0) and (DLLGetLastError <> ERROR_ALREADY_EXISTS);
  if not Result then
  begin
    if Handle <> 0 then CloseHandle(Handle);
    ReportInstallerError('InstallInProgress');
  end;
end;

function ReadRegisteredAppDir(var AppDir: String): Boolean;
var
  Key: THandle;
  Status: Longint;
  Location, Command, Uninstaller, Name: String;
begin
  AppDir := '';
  // Distinguish a fresh install from a key that exists but cannot be read.
  Status := OpenInstallRecord($80000001, UninstallKey, 0, KEY_QUERY_VALUE, Key);
  Result := Status = ERROR_FILE_NOT_FOUND;
  if Status <> 0 then Exit;
  CloseInstallRecord(Key);

  if not RegQueryStringValue(HKCU, UninstallKey, 'Inno Setup: App Path', AppDir) or
     not RegQueryStringValue(HKCU, UninstallKey, 'InstallLocation', Location) or
     not RegQueryStringValue(HKCU, UninstallKey, 'UninstallString', Command) then Exit;

  if (Length(AppDir) <= 3) or (Copy(AppDir, 2, 2) <> ':\') or
     (Pos(Uppercase(Copy(AppDir, 1, 1)), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') = 0) or
     PathHasInvalidCharacters(AppDir, True) or
     not PathSame(AppDir, ExpandFileName(AppDir)) or
     not PathSame(AppDir, RemoveBackslashUnlessRoot(Location)) or
     not DirExists(AppDir) then Exit;

  if (Length(Command) < 2) or (Copy(Command, 1, 1) <> '"') or
     (Copy(Command, Length(Command), 1) <> '"') then Exit;
  Uninstaller := Copy(Command, 2, Length(Command) - 2);
  Name := Lowercase(ExtractFileName(Uninstaller));
  Result := PathSame(AppDir, ExtractFileDir(Uninstaller)) and
    (Copy(Name, 1, 5) = 'unins') and (ExtractFileExt(Name) = '.exe') and
    FileExists(Uninstaller) and FileExists(ChangeFileExt(Uninstaller, '.dat')) and
    FileExists(AppDir + '\starport-release.json');
end;

function InitializeSetup(): Boolean;
begin
  Result := LockInstaller();
  if Result and not ReadRegisteredAppDir(PreviousAppDir) then
    Result := ReportInstallerError('InvalidInstallation');
end;

function LaunchRequested(): Boolean;
begin
  Result := LaunchOption.Checked;
end;

function AddOption(Title: String; Y: Integer; Selected: Boolean): TNewCheckBox;
begin
  Result := TNewCheckBox.Create(WizardForm);
  Result.Parent := WizardForm.SelectDirPage;
  Result.SetBounds(WizardForm.DirEdit.Left, Y, WizardForm.DirEdit.Width, ScaleY(24));
  Result.Caption := CustomMessage(Title);
  Result.Checked := Selected;
end;

procedure ApplyHeading(LabelControl: TNewStaticText);
begin
  LabelControl.StyleElements := LabelControl.StyleElements - [seFont];
  if IsDarkInstallMode then LabelControl.Font.Color := StrToColor('#dfb87d')
  else LabelControl.Font.Color := StrToColor('#245f92');
  LabelControl.Font.Size := 18;
  LabelControl.Font.Style := [fsBold];
end;

function DesktopDefault(): Boolean;
var
  Previous, Arg: String;
  I: Integer;
begin
  Result := PreviousAppDir = '';
  if not Result then
    Result := FileExists(ExpandConstant('{autodesktop}\StarPort.lnk')) and
      RegQueryStringValue(HKCU, UninstallKey, 'Inno Setup: Selected Tasks', Previous) and
      (Pos(',desktop,', ',' + Lowercase(Previous) + ',') > 0);
  // Respect task overrides even on the combined, interactive page.
  for I := 1 to ParamCount do
  begin
    Arg := Lowercase(ParamStr(I));
    if Pos('/tasks=', Arg) = 1 then Result := False
    else if Pos('/mergetasks=', Arg) <> 1 then Continue;
    Arg := ',' + Copy(Arg, Pos('=', Arg) + 1, Length(Arg)) + ',';
    if (Pos(',desktop,', Arg) > 0) or (Pos(',*desktop,', Arg) > 0) then Result := True;
    if Pos(',!desktop,', Arg) > 0 then Result := False;
  end;
end;

procedure InitializeWizard();
var
  AccentLeft, OptionTop: Integer;
begin
  // Inno has already applied /DIR and /LOADINF. Keep the confirmation page on upgrades.
  if PreviousAppDir <> '' then
  begin
    WizardForm.DirEdit.Text := PreviousAppDir;
    WizardForm.DirEdit.ReadOnly := True;
    WizardForm.DirBrowseButton.Enabled := False;
  end;

  with WizardForm do
  begin
    WizardSmallBitmapImage.SetBounds(ScaleX(36), ScaleY(8), ScaleY(46), ScaleY(46));
    AccentLeft := WizardSmallBitmapImage.Left + WizardSmallBitmapImage.Width + ScaleX(14);
    ApplyHeading(PageNameLabel);
    PageNameLabel.SetBounds(AccentLeft, ScaleY(7), MainPanel.Width - AccentLeft - ScaleX(12), ScaleY(32));
    PageDescriptionLabel.Left := AccentLeft;
    PageDescriptionLabel.Top := ScaleY(37);
    PageDescriptionLabel.Width := PageNameLabel.Width;
    ApplyHeading(FinishedHeadingLabel);
    FinishedHeadingLabel.SetBounds(AccentLeft, ScaleY(37), PageNameLabel.Width, ScaleY(38));
    FinishedLabel.Left := ScaleX(36);
    FinishedLabel.Top := ScaleY(105);
    SelectDirBitmapImage.Visible := False;
    SelectDirLabel.Visible := False;
    SelectDirBrowseLabel.Top := ScaleY(25);
    SelectDirBrowseLabel.Font.Style := [fsBold];
    DirEdit.Top := ScaleY(51);
    DirBrowseButton.Top := DirEdit.Top + (DirEdit.Height - DirBrowseButton.Height) div 2;
    OptionTop := DirEdit.Top + DirEdit.Height + ScaleY(24);
    DesktopOption := AddOption('Desktop', OptionTop, DesktopDefault());
    LaunchOption := AddOption('StartStarPort', OptionTop + ScaleY(31), GetPreviousData('Launch', '1') = '1');
  end;
end;

procedure RegisterPreviousData(PreviousDataKey: Integer);
begin
  if LaunchOption.Checked then SetPreviousData(PreviousDataKey, 'Launch', '1')
  else SetPreviousData(PreviousDataKey, 'Launch', '0');
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CurPageID = wpSelectDir) and not WizardSilent and
     (Length(WizardDirValue) > {#MaxDirLength}) then
    Result := ReportInstallerError('PathTooLong');
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  // Inno only populates TasksList when it reaches this page, after NextButtonClick.
  Result := (PageID = wpSelectProgramGroup) or (PageID = wpSelectTasks);
  if PageID = wpSelectTasks then
  begin
    if not WizardSilent then
    begin
      if DesktopOption.Checked then WizardSelectTasks('desktop')
      else WizardSelectTasks('!desktop');
    end
    else if (PreviousAppDir <> '') and not DesktopDefault() then
      WizardSelectTasks('!desktop');
  end;
end;

procedure SetFinishedMessage();
var
  Key: String;
begin
  // Leave Inno's restart instructions intact when a reboot is required.
  if WizardForm.YesRadio.Visible then Exit;
  if PreviousAppDir <> '' then Key := 'Updated' else Key := 'Installed';
  if WizardIsTaskSelected('desktop') then Key := Key + 'WithDesktop'
  else Key := Key + 'StartMenu';
  with WizardForm.FinishedLabel do
  begin
    Width := WizardForm.FinishedPage.ClientWidth - 2 * Left;
    WordWrap := True;
    Caption := CustomMessage(Key);
    AdjustHeight;
  end;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID = wpSelectDir then
  begin
    WizardForm.ActiveControl := WizardForm.NextButton;
    if PreviousAppDir <> '' then WizardForm.NextButton.Caption := CustomMessage('Update');
  end;
  if CurPageID = wpFinished then
  begin
    SetFinishedMessage();
    WizardForm.WizardSmallBitmapImage.Parent := WizardForm.FinishedPage;
    WizardForm.WizardSmallBitmapImage.Top := ScaleY(30);
    WizardForm.RunList.Visible := False;
    if (WizardForm.RunList.Items.Count > 0) and LaunchOption.Checked then
    begin
      WizardForm.NextButton.Caption := CustomMessage('Open');
      WizardForm.NextButton.Width := WizardForm.NextButton.Width + ScaleX(36);
    end;
    WizardForm.NextButton.Left := WizardForm.CancelButton.Left +
      WizardForm.CancelButton.Width - WizardForm.NextButton.Width;
  end;
end;

function Control(AppDir, Operation: String): Boolean;
var
  ExitCode: Integer;
begin
  if not FileExists(AppDir + '\runtime\node.exe') then
  begin
    Result := Operation = 'stop';
    Exit;
  end;
  Result := Exec(AppDir + '\runtime\node.exe',
    '"' + AppDir + '\scripts\package-control.mjs" ' + Operation,
    AppDir, SW_HIDE, ewWaitUntilTerminated, ExitCode) and (ExitCode = 0);
end;

function CloseStarPort(AppDir: String): Boolean;
var
  AppFile: String;
  ExitCode: Integer;
begin
  Result := Control(AppDir, 'stop');
  AppFile := AppDir + '\StarPort.exe';
  if Result and FileExists(AppFile) then
  begin
    if not Exec(AppFile, '--close-windows', AppDir, SW_HIDE,
      ewWaitUntilTerminated, ExitCode) then Result := False
    else if ExitCode <> 0 then
    begin
      { A launcher can still be attaching its tray when the service stops.
        Retry only the graceful window close, never a refused service stop. }
      Sleep(1200);
      Result := Exec(AppFile, '--close-windows', AppDir, SW_HIDE,
        ewWaitUntilTerminated, ExitCode) and (ExitCode = 0);
    end;
  end;
end;

function ClosePriorBrowser(): Boolean;
var
  AppFile: String;
  ExitCode: Integer;
begin
  Result := True;
  if not DirExists(ExpandConstant('{localappdata}\StarPort\edge-window')) then Exit;
  AppFile := ExpandConstant('{tmp}\StarPortUpgrade.exe');
  if not FileExists(AppFile) then ExtractTemporaryFile('StarPortUpgrade.exe');
  if not FileExists(ExpandConstant('{tmp}\starport-release.json')) then
    ExtractTemporaryFile('starport-release.json');
  Log('Checking for a dedicated StarPort browser left by the previous launcher.');
  Result := Exec(AppFile, '--close-windows', ExpandConstant('{tmp}'), SW_HIDE,
    ewWaitUntilTerminated, ExitCode) and (ExitCode = 0);
end;

function CarryOver(AppDir, Action: String): Boolean;
var
  ExitCode: Integer;
  Command: String;
begin
  Command := '"' + ExpandConstant('{tmp}\workshop-migrate.mjs') + '" ' + Action +
    ' "' + AppDir + '" "' + ExpandConstant('{tmp}\legacy.json') +
    '" "' + ExpandConstant('{tmp}\migrated.json') + '"';
  Result := Exec(AppDir + '\runtime\node.exe', Command, AppDir, SW_HIDE, ewWaitUntilTerminated, ExitCode) and (ExitCode = 0);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Lines: TArrayOfString;
  LocalSource, Marker: String;
begin
  if CurStep <> ssPostInstall then Exit;
  if (PreviousAppDir <> '') and FileExists(ExpandConstant('{tmp}\migrated.json')) then
    if not CarryOver(PreviousAppDir, 'cleanup') then Log('Workshop cleanup will leave modified files untouched.');
  { A separately downloaded, signed mirror can sit beside setup for offline use.
    Never copy the mirror into the application or install anything on first run. }
  LocalSource := ExpandConstant('{src}\StarPort-Workshop');
  Marker := ExpandConstant('{app}\starport-workshop-local.txt');
  if FileExists(LocalSource + '\catalog.json') then
  begin
    SetArrayLength(Lines, 1);
    Lines[0] := LocalSource;
    SaveStringsToUTF8File(Marker, Lines, False);
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  RegisteredDir: String;
  Details: AnsiString;
begin
  Result := '';
  if Length(ExpandConstant('{app}')) > {#MaxDirLength} then
    Result := CustomMessage('PathTooLong')
  else if not ReadRegisteredAppDir(RegisteredDir) or not PathSame(RegisteredDir, PreviousAppDir) then
    Result := CustomMessage('InvalidInstallation')
  else if PreviousAppDir <> '' then
  begin
    if not PathSame(ExpandConstant('{app}'), PreviousAppDir) then
      Result := CustomMessage('InvalidInstallation')
    else if not CloseStarPort(PreviousAppDir) then Result := CustomMessage('WaitForStarPort')
    else if FileExists(PreviousAppDir + '\starport-release.json') then
    begin
      if not ClosePriorBrowser() then
      begin
        Result := CustomMessage('WaitForStarPort');
        Exit;
      end;
      if not FileExists(ExpandConstant('{tmp}\workshop-migrate.mjs')) then
      begin
        ExtractTemporaryFile('workshop-migrate.mjs');
        ExtractTemporaryFile('legacy.json');
      end;
      if not CarryOver(PreviousAppDir, 'prepare') then
      begin
        Result := CustomMessage('MigrationFailure');
        if LoadStringFromFile(ExpandConstant('{tmp}\migrated.json.error'), Details) then
          Result := Result + #13#10 + UTF8Decode(Details);
      end;
    end;
  end;
end;

function InitializeUninstall(): Boolean;
var
  RemoveData: Boolean;
  I: Integer;
  AppDir: String;
begin
  Result := LockInstaller();
  if not Result then Exit;
  AppDir := ExpandConstant('{app}');
  Result := CloseStarPort(AppDir);
  if not Result then
  begin
    SuppressibleMsgBox(CustomMessage('WaitForStarPort'), mbError, MB_OK, IDOK);
    Exit;
  end;
  RemoveData := False;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), '/PURGE') = 0 then RemoveData := True;
  if not UninstallSilent and not RemoveData then
    RemoveData := SuppressibleMsgBox(CustomMessage('Purge'), mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES;
  if RemoveData then
  begin
    Result := Control(AppDir, 'purge');
    if not Result then SuppressibleMsgBox(CustomMessage('PurgeFailure'), mbError, MB_OK, IDOK);
  end;
end;
