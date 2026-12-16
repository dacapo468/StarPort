#define StarPortAppId "{2210CAA7-3F6C-44F9-94EA-51E20F566D72}"

[Setup]
AppId={{#StarPortAppId}
AppName=Starport
AppVersion={#AppVersion}
AppPublisher=Starport
DefaultDirName={localappdata}\Programs\StarPort
DisableDirPage=no
DefaultGroupName=StarPort
DisableProgramGroupPage=no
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
WizardStyle=modern
ShowLanguageDialog=yes
LanguageDetectionMethod=none
UsePreviousLanguage=no
SetupIconFile=..\..\public\assets\starport-desktop-azure.ico

[Languages]
Name: en; MessagesFile: compiler:Default.isl
Name: zh; MessagesFile: "{#ChineseMessages}"

[CustomMessages]
en.Desktop=Create a desktop shortcut
zh.Desktop=创建桌面快捷方式
en.StartStarPort=Launch Starport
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

[Tasks]
Name: desktop; Description: "{cm:Desktop}"; Flags: unchecked

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
Type: files; Name: "{app}\public\assets\starport-desktop-classic.ico"
Type: files; Name: "{app}\public\assets\starport-desktop-classic-preview.png"
Type: files; Name: "{app}\public\assets\starport-desktop-v1.ico"
Type: files; Name: "{app}\public\assets\starport-desktop-v2.ico"
Type: files; Name: "{app}\public\assets\starport-desktop-v2.png"
Type: files; Name: "{app}\public\assets\starport-desktop-v2-preview.png"
Type: files; Name: "{app}\public\assets\starport-desktop.png"
Type: files; Name: "{app}\public\assets\starport-desktop-preview.png"

[Icons]
Name: "{group}\StarPort"; Filename: "{app}\StarPort.exe"; WorkingDir: "{app}"
Name: "{autodesktop}\StarPort"; Filename: "{app}\StarPort.exe"; WorkingDir: "{app}"; Tasks: desktop

[Run]
Filename: "{app}\StarPort.exe"; Description: "{cm:StartStarPort}"; Flags: postinstall nowait skipifsilent

[Code]
const
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{#StarPortAppId}_is1';
  InstallerMutex = 'Global\StarPort.Setup.{#StarPortAppId}';
  ERROR_FILE_NOT_FOUND = 2;
  ERROR_ALREADY_EXISTS = 183;
  KEY_QUERY_VALUE = $0001;

var
  PreviousAppDir: String;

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

procedure InitializeWizard();
begin
  // Inno has already applied /DIR and /LOADINF to DirEdit.
  if PreviousAppDir <> '' then WizardForm.DirEdit.Text := PreviousAppDir;
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PageID = wpSelectDir) and (PreviousAppDir <> '');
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
    Result := Exec(AppFile, '--close-windows', AppDir, SW_HIDE,
      ewWaitUntilTerminated, ExitCode) and (ExitCode = 0);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  RegisteredDir: String;
begin
  Result := '';
  if not ReadRegisteredAppDir(RegisteredDir) or not PathSame(RegisteredDir, PreviousAppDir) then
    Result := CustomMessage('InvalidInstallation')
  else if PreviousAppDir <> '' then
  begin
    if not PathSame(ExpandConstant('{app}'), PreviousAppDir) then
      Result := CustomMessage('InvalidInstallation')
    else if not CloseStarPort(PreviousAppDir) then Result := CustomMessage('WaitForStarPort');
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
