# Bulk Message

Sends a personalised WhatsApp message to family members from an Excel list. Runs only on this Mac.

## Use it

Needs Node.js 22 or newer. First time only: `npm install`

    npm start

It opens http://localhost:4600. Keep the Terminal window open; press Ctrl+C to quit.

1. Scan the QR code from WhatsApp on your phone (Linked devices).
2. Upload an `.xlsx` or `.csv` list. Numbers are checked automatically.
3. Write a message, attach an image, MP4 or PDF, or both.
4. Send a test to yourself, then send to everyone selected.

To try it without WhatsApp: `npm run demo`

## Good to know

- WhatsApp Web is used unofficially. WhatsApp can restrict or ban a number that sends many similar messages.
- Keep the lid open while sending. The app stops the Mac from idle-sleeping.
- After quitting mid-send, open the send and press Resume. Nobody already messaged is messaged again.
- Everything, including the WhatsApp login, is in `data/`. Don't share that folder. Deleting it erases all lists and history.

- If WhatsApp won't open, go to the connection page and use Try again, then Reset connection. A reset needs a new QR scan but keeps your lists and history.

## For developers

`npm test`, `npm run typecheck`. Terms are defined in `CONTEXT.md`. Settings: `PORT`, `DATA_DIR`, `CHROME_PATH`, `SHOW_BROWSER=1`.
