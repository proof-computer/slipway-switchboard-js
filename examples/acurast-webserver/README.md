# Slipway Switchboard Acurast Webserver Example

Adapted from Acurast's `app-webserver` example. This version boots
`@proof-computer/slipway-runtime`, attaches
`@proof-computer/slipway-switchboard`, waits for `prepare()`, starts the local
HTTP or HTTPS server, then calls `reportReady()`.

The example uses Switchboard runtime config for managed ingress. It is
source-only in this repository and is not included in the npm package tarball.

This example is complete for the current no-spend package docs baseline. The
next package-cleanup boundary is Turn 6 factory-token product-flow alignment,
not additional selected Acurast example ports.
