# User guide: tpt-family-hub

Written for: family members using the app on their phones and computers.

The app holds the family's chat, lists, calendar and private vault. Everything lives on your devices. A family hub at home can help devices find each other and pass messages along, but the app works without it.

## Two ways to connect

**Hub Mode.** A family hub is running at home. When you open the app on the home Wi-Fi, the badge at the top reads **Hub**. Devices find each other through the hub. Messages sent while a device is off are kept by the hub and delivered when that device comes back.

**P2P Mode.** No hub is reachable, so the badge reads **P2P**. Devices pair directly, using a Magic Link. Open **Add a device** on one phone and choose "I'm adding a new device". It shows a link. Send it to the other phone by SMS or WhatsApp. On the other phone, choose "Someone sent me a link", paste the link, and send back the reply link it makes. Paste the reply link on the first phone and tap **Connect**.

Links are long, so the app creates them in one go and you paste them once. A link works only for the pairing it was made for.

The badge changes from P2P to Hub on its own when a hub becomes reachable. This check runs every 30 seconds while you are in P2P Mode.

**Hub Mode: family room code.** The first device creates a family room and gets a 6-digit code. Other devices enter that code under **Chat** to join. Keep the code private. The room lasts 24 hours on the hub, and if the hub restarts you will need to create or join the room again.

## Chat

- **Rooms:** `#general`, `#parents` and `#kids`. Each shows a count of messages you have not read.
- **Direct messages:** start one by pasting the other person's device key (shown under "This device's key" on their phone), or open one they have already started with you. Direct messages are sealed on your device. Family members cannot see them, and neither can the hub.
- **Reactions:** tap a reaction under a message. Tap it again to remove yours.
- **Reply and thread:** **Reply** marks a reply to a message. **Thread** opens the replies to it beside the chat.
- **Synced:** the line under the chat name says whether your changes have reached the hub or paired devices. "Saved on this device" means they will go out when a link comes back.
- **Shopping suggestions:** if someone writes "Buy milk" in a room, the app offers to add milk to your Groceries list.

## Lists

- **Shopping lists** sort items into categories (Dairy, Produce, and so on). You can edit the categories under **Categories**: one line per category, such as "Dairy: milk, cheese". The first matching line wins.
- **Weekly Groceries:** the template starts a list that unticks itself every Sunday, on each device, in that device's time zone.
- **Chores:** assign a person, tick the chore when it is done, and the history shows who did it and when. Two people ticking the same chore both appear in the history.
- **Notes:** free text, no ticks.
- Reorder with the arrows. Edit or delete an item with its buttons. **Untick all** clears every tick in the list.

If two people tick the same item at the same time, it ends up ticked.

## Calendar

- Switch between **Week**, **Day** and **Agenda**. Use the arrows to move through time, and **Today** to return.
- Each family member has a colour. Their events use it.
- **Repeats:** an event can repeat every day or every week. Repeats do not adjust for daylight-saving changes, so a repeating event may appear an hour out after a clock change.
- **Conflicts:** if two people change the same event while apart, both versions are shown under "Two versions of an event". Choose **Keep this one**, or edit the event to combine them.
- **Reminders are not in this version.** The calendar will not notify you before an event yet.
- **Location prompts are not in this version.** Location is a text note only.

## Vault

The vault holds things you would not want passed around: Wi-Fi passwords, emergency contacts, and medical details such as allergies.

- **Set up once:** choose a family passphrase of at least 12 characters, with letters, numbers or symbols mixed. Type it twice and tick the box to confirm.
- **There is no recovery.** If the passphrase is lost, nobody can open the vault, including the people who built this app. Write the passphrase down and keep it somewhere safe.
- **Unlock:** enter the passphrase. A device that has been shared the vault may also open it at start-up without the passphrase, but it locks again after 5 minutes of no use, and then it asks for the passphrase.
- **Add entries:** pick a type (Wi-Fi, emergency contact, medical), fill in the fields, and save. Entries are encrypted on your device before they are sent anywhere.
- **Share with a device:** paste another device's key to give that device access to the vault. Only share with a device that belongs to a family member.
- **Change passphrase:** sets a new passphrase. The vault key does not change, so a device that already has the vault keeps it. Changing the passphrase does not revoke a device.
- **Guest Wi-Fi QR codes and recipes or documents are not in this version.**

**Known limit:** a device that has the vault open can read it. Keep your phone locked, and sign out of shared computers.

## Backups

A backup is a single file with the family's data: chat, lists, calendar and the sealed vault.

- Export and restore are in **Settings → Backup**. **Note: those buttons are being added to Settings in this build; until then, backups cannot be made from the app.**
- The file does **not** contain your device's private key. A restored device gets a new identity, and must be added to the family again by Magic Link or by room code.
- The vault stays encrypted in the file. You still need its passphrase to open it.
- Keep backups somewhere private, since they contain chat and lists.

## What the hub can and cannot see

If you run a family hub, here is what it sees. This is also in the [admin guide](admin-guide.md).

- **It can read:** family chat messages in the rooms, lists and calendar updates, while they are relayed or waiting in its queue. It also knows the room codes and which devices are in each room.
- **It cannot read:** direct messages, or anything in the vault.

Chat, lists and calendar are not end-to-end encrypted in this version. That is a deliberate trade-off to keep the hub simple, and it may change. Think about this before you decide who runs the hub.

## If something goes wrong

- **The badge says P2P when you expect Hub:** check the hub is on and that you are on the home Wi-Fi. Wait up to 30 seconds for the badge to change.
- **"Could not rejoin the family room":** the hub has restarted and forgotten the room. Create a new family room, and have the others join with the new code.
- **"That passphrase did not unlock the vault":** check the passphrase, including capital letters. The app does not say which part was wrong, on purpose.
- **Storage warning on a phone:** the browser may clear the app's data if the phone runs low on space. Use Settings to check storage, and make a backup regularly.
