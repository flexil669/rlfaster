@echo off
setlocal
title RLFaster - suivi automatique des rangs
set "DIR=%USERPROFILE%\rlfaster-connector"
echo Ce module facultatif lit uniquement le journal local de Rocket League.
echo Il transmet au site ton rang et ton MMR confirmes, jamais le journal entier.
echo Il conserve ton connecteur de matchs, ton jeton et sa tache automatique.
echo Il fonctionne avec l'ancien connecteur Node.js index.mjs.
if not exist "%DIR%\index.mjs" (
  echo Connecteur Node.js introuvable dans "%DIR%".
  echo Ne remplace pas ton connecteur existant. Demande de l'aide sur RLFaster.
  pause
  exit /b 1
)
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js introuvable.
  pause
  exit /b 1
)
choice /C ON /N /M "Installer le suivi des rangs ? [O/N]"
if errorlevel 2 exit /b 0
curl.exe --fail --silent --show-error --proto =https --output "%DIR%\rank-sync.new.mjs" "https://www.rlfaster.fr/downloads/rank-sync.mjs"
if errorlevel 1 goto failed
node --check "%DIR%\rank-sync.new.mjs"
if errorlevel 1 goto failed
move /Y "%DIR%\rank-sync.new.mjs" "%DIR%\rank-sync.mjs" >nul
if errorlevel 1 goto failed
findstr /L /C:"rank-sync.mjs" "%DIR%\index.mjs" >nul
if not errorlevel 1 goto done
set "BACKUP=%DIR%\index.mjs.before-ranks-%RANDOM%.bak"
copy "%DIR%\index.mjs" "%BACKUP%" >nul
if errorlevel 1 goto failed
>>"%DIR%\index.mjs" echo(
>>"%DIR%\index.mjs" echo import { startRankSync as startRlfasterRankSync } from './rank-sync.mjs';
>>"%DIR%\index.mjs" echo startRlfasterRankSync^(^);
node --check "%DIR%\index.mjs"
if errorlevel 1 (
  copy /Y "%BACKUP%" "%DIR%\index.mjs" >nul
  goto failed
)
:done
echo.
echo Installation terminee. Redemarre ton PC pour relancer le connecteur.
echo Puis lance une recherche classee seul, sur un seul mode a la fois.
echo Le rang sera actualise lors de la prochaine recherche confirmee.
pause
exit /b 0
:failed
echo.
echo Installation interrompue. Ton connecteur de matchs n'a pas ete volontairement remplace.
pause
exit /b 1
