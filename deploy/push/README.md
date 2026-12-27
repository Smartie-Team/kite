# iPhone push

Your homeserver tells this small server that something is new, and it tells Apple. Kite asks for event ids only, so neither this server nor Apple gets message text or senders. The iPhone fetches the message itself, decrypts it and fills in the words ([how](../../docs/HOW-IT-WORKS.md#push-that-says-what-was-written)).

```
Kite ── registers ──► homeserver ──► Sygnal (this) ──► Apple ──► iPhone
```

## Set it up

1. In the Apple developer account, turn on Push Notifications for the app ID and create an APNs key. Download the `.p8` file. Apple lets you do that once.
2. Save it as `keys/apns.p8` here. Git ignores that folder. Sygnal must be able to read the file.
3. Put the key ID and team ID into `sygnal.yaml`. Leave `platform: sandbox` for builds from Xcode. TestFlight and the App Store need `production`.
4. Run `docker compose up -d`.
5. Let the homeserver reach it. It should not be open to the internet: anyone who can reach it can send it requests.
6. Put `VITE_PUSH_GATEWAY_URL=http://<host>:5000/_matrix/push/v1/notify` into `.env.local`, build the app and sign it with the push entitlement.

The compose file only listens on `127.0.0.1`. If the homeserver runs in Docker, put both on one Docker network and use `http://sygnal:5000/_matrix/push/v1/notify`.

`VITE_PUSH_APP_ID` must match the name in `sygnal.yaml` exactly. For a name it doesn't know, Sygnal says the token is bad, and the homeserver forgets your phone.

## Sandbox or production

A token works only with the Apple server it came from. What counts is the signed app, not the entitlements file in the repository. `codesign -d --entitlements - App.app` shows it.

| Build | `aps-environment` | `platform` in `sygnal.yaml` |
| --- | --- | --- |
| Run from Xcode | `development` | `sandbox` |
| TestFlight, App Store | `production` | `production` |

After a switch, open Kite once so it registers again.

## When nothing arrives

Test with a real iPhone and a second account, because your own messages don't notify you. Lock the phone first. Then look at `docker compose logs sygnal`:

| Log | Meaning |
| --- | --- |
| `Sending (attempt 0)`, then `Handled request` with 200 | Apple took it. Look at the phone: notification permission, Focus. |
| `400 BadDeviceToken` | Wrong platform or token format. Fix it, then open Kite again. |
| `400 DeviceTokenNotForTopic` | The app's bundle ID isn't the `topic`. |
| `410 Unregistered` | The app was deleted, or the token is old. |
| `403 InvalidProviderToken` | The key, key ID or team ID is wrong. |
| Nothing | The homeserver sent nothing. Is the chat muted? Is there a pusher for this phone? `GET /_matrix/client/v3/pushers` lists them. |

## Private addresses

Tuwunel refuses to send to private addresses. Its log then says "All resolved addresses are denied by network.http.ip_range_denylist". Set `ip_range_denylist` under `[global.network.http]` to the default list without the range this server is in, and keep the rest. That also lets Tuwunel's other outgoing requests reach that range, so pick the smallest one you can. Tested with Tuwunel 2.1.1.

## Read on the Mac, gone from the iPhone

When you read something on another device, the homeserver sends a push with counts only. Sygnal turns it into a new number on the icon, and iOS doesn't wake Kite for that, so the banner stays until something else wakes it. One more field wakes it. Put this into a module that Sygnal can import, and use its class as the app's `type`:

```python
from sygnal.apnspushkin import ApnsPushkin


class WakingApnsPushkin(ApnsPushkin):
    """Lets counts-only notifications wake the app, so it can take back banners of messages read on another device."""

    def _get_payload_full(self, n, device, log, send_badge_counts):
        payload = super()._get_payload_full(n, device, log, send_badge_counts)
        if payload and not n.event_id and not n.type:
            payload["aps"]["content-available"] = 1
        return payload
```

It overrides a private method of Sygnal 0.17.0, so check it when you update. iOS never wakes an app that was swiped away, and it may delay these pushes when there are many.

## Not covered

Ringing for calls while the app is closed needs more than this. See the main README.
