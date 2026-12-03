!macro customInstall
  ; Open a selected folder in a new Intelligent Terminal local terminal.
  ; Args go after `--` so Electron/Chromium does not swallow them. Use
  ; `--open-terminal-path="%1."` so paths with spaces stay one token and drive
  ; roots (`C:\`) do not break Windows quote parsing.
  WriteRegStr SHCTX "Software\Classes\Directory\shell\Intelligent Terminal" "MUIVerb" "Open in Intelligent Terminal"
  WriteRegStr SHCTX "Software\Classes\Directory\shell\Intelligent Terminal" "Icon" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHCTX "Software\Classes\Directory\shell\Intelligent Terminal\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" -- --open-terminal-path="%1."'

  ; Open the directory currently displayed by Explorer.
  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\Intelligent Terminal" "MUIVerb" "Open in Intelligent Terminal"
  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\Intelligent Terminal" "Icon" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\Intelligent Terminal\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" -- --open-terminal-path="%V."'
!macroend

!macro customUnInstall
  DeleteRegKey SHCTX "Software\Classes\Directory\shell\Intelligent Terminal"
  DeleteRegKey SHCTX "Software\Classes\Directory\Background\shell\Intelligent Terminal"
!macroend
