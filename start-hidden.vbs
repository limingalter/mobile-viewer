Option Explicit
Dim sh, fso, here
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = here
' Starts supervisor.js without a console window. Stop it from Task Manager if needed.
sh.Run "cmd.exe /c node supervisor.js", 0, False
