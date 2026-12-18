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
