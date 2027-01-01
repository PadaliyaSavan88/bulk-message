# Bulk Message

A personal portal for telling family members about family functions over WhatsApp. One person uses it, with one WhatsApp account.

## Language

**Connected account**:
The one WhatsApp account, linked by QR scan, that messages are sent from.
_Avoid_: User, client, session

**Sheet**:
The uploaded spreadsheet of family members and their mobile numbers.
_Avoid_: Database, import

**Family member**:
A person listed in a sheet, whether or not their number is on WhatsApp.
_Avoid_: Customer, lead, user

**Recipient**:
A family member selected to receive a particular message.
_Avoid_: Target, contact

**Message**:
What is prepared once and sent to every recipient: text, one attachment, or both. Any text can be personalised for each recipient.
_Avoid_: Template, campaign

**Send**:
One run of delivering a message to its recipients, which can be paused, resumed or stopped.
_Avoid_: Campaign, blast, broadcast

## Number status

**On WhatsApp**:
The number was checked and has a WhatsApp account. Only these family members can become recipients.

**Not on WhatsApp**:
The number is valid but was checked and has no WhatsApp account.

**Invalid number**:
The value in the sheet cannot be a mobile number, so it is never checked.

## Send result

**Sent**:
WhatsApp accepted the message for this recipient. It does not mean delivered or read.
_Avoid_: Delivered

**Failed**:
The message definitely did not go out to this recipient, so retrying is safe.

**Unclear**:
It is not known whether the message went out. It is never resent automatically.

**Not sent**:
The send was stopped before reaching this recipient, so nothing went out.
