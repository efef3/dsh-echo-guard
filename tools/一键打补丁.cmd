@echo off
chcp 65001 >nul
echo.
echo dsh-echo-guard: 给 DSH 打宿主补丁
echo 会做三件事：允许写 assistant 署名、让 token meter 跳过步骤外消息。
echo 找不到 DSH、或者装了多个，会停下让你指定，不会乱改。
echo.
node "%~dp0patch-host.mjs" --write
echo.
echo 打完要重启 DSH 才生效。
pause
