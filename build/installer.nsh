; Extra steps for CouchDeck's Windows installer (electron-builder NSIS, see "nsis" in package.json).
;
; Uninstalling from Windows (Settings > Apps, or Uninstall CouchDeck in the Start menu) removes the program, its
; shortcuts and, through deleteAppDataOnUninstall, CouchDeck's data in AppData. These lines also take away the two
; things CouchDeck itself adds to Windows while it runs, but only when they point at this install's CouchDeck.exe:
;   - its "start when the PC turns on" entry (Settings > Start with Windows),
;   - its registration as the app for Game Bar links (gamebar.js).
; An update runs the old uninstaller with --updated first; then nothing here happens, so settings and the startup
; entry stay.

; ${result} = 1 when ${haystack} contains ${needle} (any case), else 0.
!macro couchdeckContains result needle haystack
  StrCpy ${result} 0
  StrLen $R9 "${needle}"
  StrCpy $R8 0
  ${Do}
    StrCpy $R7 "${haystack}" $R9 $R8
    ${If} $R7 == ""
      ${ExitDo}
    ${EndIf}
    ${If} $R7 == "${needle}"
      StrCpy ${result} 1
      ${ExitDo}
    ${EndIf}
    IntOp $R8 $R8 + 1
  ${Loop}
!macroend

; Removes HKCU\Software\Classes\<scheme> when its open command runs this install's CouchDeck.exe.
!macro couchdeckDropLink scheme
  ReadRegStr $R5 HKCU "Software\Classes\${scheme}\shell\open\command" ""
  ${If} $R5 != ""
    !insertmacro couchdeckContains $R4 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" $R5
    ${If} $R4 == 1
      DeleteRegKey HKCU "Software\Classes\${scheme}"
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    ; Startup entry: any value in the user's Run list that starts this CouchDeck.exe.
    StrCpy $R3 0
    ${Do}
      EnumRegValue $R2 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $R3
      ${If} $R2 == ""
        ${ExitDo}
      ${EndIf}
      ReadRegStr $R5 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $R2
      !insertmacro couchdeckContains $R4 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" $R5
      ${If} $R4 == 1
        DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $R2
        DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" $R2
      ${Else}
        IntOp $R3 $R3 + 1
      ${EndIf}
    ${Loop}
    !insertmacro couchdeckDropLink "ms-gamebar"
    !insertmacro couchdeckDropLink "ms-gamebarservices"
    ; Update downloads CouchDeck left in Temp.
    Delete "$TEMP\CouchDeck-*-win.zip*"
    Delete "$TEMP\CouchDeck-*-setup.exe*"
    Delete "$TEMP\couchdeck-update.*"
  ${EndIf}
!macroend
