[Setup]
AppId={{2210CAA7-3F6C-44F9-94EA-51E20F566D72}
AppName=Starport
AppVersion={#AppVersion}
AppPublisher=Starport
DefaultDirName={localappdata}\Programs\StarPort
DefaultGroupName=StarPort
DisableProgramGroupPage=no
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
function Control(Operation: String): Boolean;
var
  ExitCode: Integer;
  AppDir: String;
begin
  AppDir := ExpandConstant('{app}');
  if not FileExists(AppDir + '\runtime\node.exe') then
  begin
    Result := Operation = 'stop';
    Exit;
  end;
  Result := Exec(AppDir + '\runtime\node.exe',
    '"' + AppDir + '\scripts\package-control.mjs" ' + Operation,
    AppDir, SW_HIDE, ewWaitUntilTerminated, ExitCode) and (ExitCode = 0);
end;

function CloseStarPort(): Boolean;
var
  AppFile: String;
  ExitCode: Integer;
begin
  Result := Control('stop');
  AppFile := ExpandConstant('{app}\StarPort.exe');
  if Result and FileExists(AppFile) then
    Result := Exec(AppFile, '--close-windows', ExpandConstant('{app}'), SW_HIDE,
      ewWaitUntilTerminated, ExitCode) and (ExitCode = 0);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if not CloseStarPort() then Result := CustomMessage('WaitForStarPort');
end;

function InitializeUninstall(): Boolean;
var
  RemoveData: Boolean;
  I: Integer;
begin
  Result := CloseStarPort();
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
    Result := Control('purge');
    if not Result then SuppressibleMsgBox(CustomMessage('PurgeFailure'), mbError, MB_OK, IDOK);
  end;
end;
