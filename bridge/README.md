# moose · connect your google drive

**optional.** you can use moose offline first. backups are manual. the app includes the two files you need, so you can complete setup from **settings → backups** without opening a source file.

## 1. save your private codes

open **set up a new bridge → generate private codes**. save the pairing code in a password manager before closing the panel. keep the two values separate.

| value | where it belongs |
| --- | --- |
| pairing code | your password manager and moose on each device. it unlocks the backup. losing it can make recovery impossible. |
| signing key | the script property named `MOOSE_SIGNING_KEY`. it lets the script check requests. |

never paste these values into chat, source code, git, the deployment address or the demo api key fields. do not give anyone edit access to the script. if you copy private values, be aware of any clipboard history or syncing on your device.

## 2. set up the script once

1. open [google apps script](https://script.google.com/) in the account that should own the backups. choose **new project**. give the project a recognizable name such as **moose backups**.
2. in **project settings**, enable **show “appsscript.json” manifest file in editor**. return to the editor. replace the contents of `Code.gs` and `appsscript.json` with the matching copies from moose. save both. the manifest adds the drive v3 service.
3. in **project settings → script properties**, add `MOOSE_SIGNING_KEY` with the **signing key** from moose. save the properties.
4. in the editor select the `setup` function and run it once. review the permissions. the script requests access to files it uses and permission to make external requests. its manifest limits those requests to the google drive files endpoint. setup checks access without writing study files. stop if asked for payment, full drive access or unrelated permissions.
5. choose **deploy → new deployment → web app**. choose **execute as me** and **who has access → anyone** only if you accept the public address described below. deploy and copy the web app url ending in `/exec`. keep it private. if your account disallows this access setting, keep using local storage.
6. in moose paste the web app address. the pairing code is already filled in if you kept the panel open. choose **check and connect**. this checks the backup list. it does not upload your study data.

google creates the [default cloud project](https://developers.google.com/apps-script/guides/cloud-platform-projects) automatically. the [advanced service](https://developers.google.com/apps-script/guides/services/advanced) uses that default project. [drive standard quotas](https://developers.google.com/workspace/drive/api/guides/limits) and [apps script quotas](https://developers.google.com/apps-script/guides/services/quotas) apply. the preview requires no paid tier, trial or billing enrollment.

## 3. test with the sample library first

- choose **back up now** once. this creates a new private folder called `moose` and adds an encrypted file. an existing folder with that name is left alone.
- choose **refresh → review**. check that the class and lecture counts match. **cancel** leaves the local library unchanged. refreshing and reviewing confirm that you can retrieve the backup.
- on a second device, enter the same address and pairing code. choose **view backups → review → restore library** only when you want to replace its local study records. the last pre-restore library remains available through **review previous local copy**. restore is blocked during practice recordings.
- back up current changes before moving between devices. copies do not merge. settings, api keys, unfinished recordings and audio stay local. moose compresses study text with gzip before aes-256-gcm encryption, supporting up to 2 mib compressed (up to 16 mib of text, while remaining compatible with older uncompressed backups and existing script deployments). the screen shows the newest 30 copies. the 300 gib budget counts bridge-created backup files in the dedicated folder. free drive space and google quotas may limit you sooner.

## privacy and troubleshooting

- the [web app](https://developers.google.com/apps-script/guides/web) runs as the owner. anyone with the address can send traffic and consume quota. the script requires time-limited signed requests before using drive. it rejects replays and exposes no deletion or overwrite command. it uses [per-file drive access](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) and checks its own folder and file metadata. file sizes and creation times remain visible to google.
- moose encrypts the study records with aes-256-gcm before uploading. the signing key and backup encryption key are derived separately from the pairing code. the pairing code stays on your device. windows keeps the connection in credential manager. the mobile preview keeps it for the current session.
- if a request times out, refresh the list before sending another backup. verify that the device clock is accurate, the correct key is saved, the address ends in `/exec`, and the folder and backups remain private and outside the trash. when updating the script, deploy a new version of the same deployment to keep its address.
- **disconnect this device** removes the saved connection and leaves backups intact. to stop access to the script itself, archive its active deployment in apps script. keep the pairing code and your local copy. no live account was connected during development.
