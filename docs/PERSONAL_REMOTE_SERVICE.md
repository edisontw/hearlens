# Personal HearLens service

The Windows controller remains available while the dedicated HearLens web process is stopped. It checks the existing loopback Edison API, GPU and the Qwen3-ASR-0.6B model catalog before starting the web process. Edison owns inference and its GPU lease. Stopping HearLens leaves Edison and MeetingFlow running.

## Windows setup

Install Node.js using the existing local installation and run the following in Windows PowerShell from the HearLens checkout.

~~~powershell
.\scripts\remote\Install-HearLensRemote.ps1
~~~

Windows asks for administrator approval to register the startup task. The task runs as the current user with limited privileges. The installer creates desktop shortcuts for starting, stopping and checking status. The controller's private configuration and log are stored under the current user's LocalAppData directory.

The individual commands are

~~~powershell
.\scripts\remote\Start-HearLens.ps1 -Open
.\scripts\remote\Stop-HearLens.ps1
.\scripts\remote\Get-HearLensStatus.ps1
~~~

The dedicated web listener uses loopback port 18444 and the controller uses loopback port 18443. Existing listeners are never stopped or adopted. The shared Edison API is expected at 127.0.0.1:8765. When it is absent, the controller may run the existing official Edison start script after checking the installed environment. It never stops Edison.

A crashed dedicated web process is restarted with bounded retries. A controller crash closes the worker's IPC channel and the worker exits. Startup registration uses a Windows scheduled task with an AtStartup trigger and an S4U, limited-user principal. A real reboot is required to verify the host's startup policy.

## Validation

~~~powershell
node --test services/remote/service-manager.test.mjs
~~~

Only the controller's own child process is stopped. The existing local HearLens server on a different port is left untouched. The Qwen model is loaded on demand by Edison when a stream is requested.

## Private HTTPS and ASR gateway

Install and sign in to Tailscale on Windows and iPhone using the same account and tailnet. Enable HTTPS certificates in the tailnet if Tailscale requests it. After stopping HearLens, run

~~~powershell
.\scripts\remote\Enable-HearLensPrivateAccess.ps1
~~~

The script checks the Windows device identity and existing Serve configuration, enables unattended Tailscale operation and configures a private HTTPS proxy on port 443. It refuses to replace another service or an existing Funnel mapping. It stores the allowed login and HTTPS origin in the private local configuration. The application accepts only that Tailscale login and checks the browser origin for HTTP mutations and WebSocket upgrades.

Tailscale Serve supplies the identity header and strips incoming copies. The gateway listens only on loopback. Local processes on the Windows host remain within the trusted boundary. Tagged devices and other Tailscale users cannot access the remote gateway. The gateway forwards only the Qwen status, load and streaming operations to Edison on loopback. It does not accept arbitrary paths or audio uploads.

The local browser endpoint is available at the controller port plus two. The Windows shortcut opens it. The remote HTTPS endpoint requires Tailscale identity. The original Edison listener and its local security settings remain unchanged.

Disable only this Serve mapping with

~~~powershell
.\scripts\remote\Enable-HearLensPrivateAccess.ps1 -Disable
~~~

The script leaves Tailscale installed and does not change other Serve mappings. It also leaves unattended mode unchanged.

## Streaming validation

The live checker can use generated silence or an existing synthetic audio file. It sends PCM in memory and writes no audio or captions.

~~~powershell
node services/remote/live-stream-check.mjs
~~~

Use the private HTTPS origin with the same checker to validate WSS after Tailscale is connected. The local Windows test used an existing synthetic six-second sample. Qwen loaded through Edison, the stream returned partials and a final result, and the Edison GPU lease was released. The initial cold load took approximately 235 seconds on this host. Private HTTPS and iPhone connectivity require Tailscale login and remain subject to real-device validation.
