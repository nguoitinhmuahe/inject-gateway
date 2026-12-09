Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
here = fso.GetParentFolderName(WScript.ScriptFullName)
bat = fso.BuildPath(here, "ngu.cmd")
sh.CurrentDirectory = here
sh.Run "cmd /c " & Chr(34) & bat & Chr(34), 0, False
