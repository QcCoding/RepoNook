Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma
Name "RepoNook"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\RepoNook Native"
Icon "${APPICON}"
UninstallIcon "${APPICON}"
!include "MUI2.nsh"
!include "FileFunc.nsh"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\RepoNook.Native"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Section
  SetOutPath "$INSTDIR"
  File /r "${PAYLOAD}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/VERIFY" $R1
  IfErrors +2
    Goto done
  CreateShortcut "$SMPROGRAMS\RepoNook Native.lnk" "$INSTDIR\RepoNook.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "RepoNook Native"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\RepoNook.exe"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  done:
SectionEnd

Section "Uninstall"
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  StrCmp $0 "$INSTDIR" 0 files
    DeleteRegKey HKCU "${KEY}"
    Delete "$SMPROGRAMS\RepoNook Native.lnk"
  files:
  Delete "$INSTDIR\RepoNook.exe"
  Delete "$INSTDIR\Lucide.LICENSE.txt"
  Delete "$INSTDIR\ThirdPartyNotices.txt"
  Delete "$INSTDIR\av_libglesv2.dll"
  Delete "$INSTDIR\libHarfBuzzSharp.dll"
  Delete "$INSTDIR\libSkiaSharp.dll"
  Delete "$INSTDIR\pdfium.dll"
  Delete "$INSTDIR\libavif\avifdec.exe"
  Delete "$INSTDIR\libavif\LICENSE.libavif"
  RMDir "$INSTDIR\libavif"
  Delete "$INSTDIR\conpty\x64\conpty.dll"
  Delete "$INSTDIR\conpty\x64\OpenConsole.exe"
  RMDir "$INSTDIR\conpty\x64"
  RMDir "$INSTDIR\conpty"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
