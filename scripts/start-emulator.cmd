@echo off
setlocal
set ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk
set PATH=%ANDROID_HOME%\emulator;%ANDROID_HOME%\platform-tools;%PATH%

REM 指定 DNS，避免模拟器只用 10.0.2.3 导致“有 IP 无域名”
REM 如需小米近似机型，把下面 AVD 改成 Xiaomi_17_Pro_API_34
set AVD=Pixel_8_API_34

emulator -avd %AVD% -dns-server 8.8.8.8,114.114.114.114,223.5.5.5 -netdelay none -netspeed full
