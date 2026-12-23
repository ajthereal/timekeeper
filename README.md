# Timekeeper

A stage timer for live events. One screen shows the time, another device controls it.

- **Display**: open the page on the iPad facing the speaker and tap "Display" (or add `#display` to the address).
- **Control**: open the same page on a phone or another iPad and tap "Control" (`#control`).

On the display iPad, set Auto-Lock to Never and, if you like, Share > Add to Home Screen for full screen.

Home and Control follow the device's light or dark setting; the Display colours stay the same in both.

**Next event:** in Control, tap "Events", then "New event", or "Duplicate" an old one. Changes save by themselves.

**Backup or move a rundown:** tap "Events", then "Copy link". Opening that link on any device imports the event.

Events are stored on each device and shared between devices that are open at the same time. There is one shared live timer, so anyone who has the address can control it.

Plain HTML, CSS and JavaScript with no build step. Devices talk through Supabase Realtime Broadcast (`sync.js`); nothing is stored in a database. Each device keeps its own copy, so the display keeps counting without internet.
