# Handoffs

A handoff shares a short text, such as one secret, through a link that ends. The text is sealed before it leaves the sender, so EnvSync stores only ciphertext and never holds the key.

## How it is sealed

The sender's browser or the CLI makes a fresh 256-bit key and seals the text with AES-256-GCM. Only the sealed form goes to the server. The key is in the link after the `#` sign, which a browser never sends, and so it is in no request, log, metric or activity record. The server keeps the SHA-256 of the link's token, not the token. A handoff holds 1 byte to 32 KiB of text.

## Making and opening

In the dashboard, open your account and use **Handoffs**: choose how long it lasts (5 minutes to 24 hours) and whether it opens once, then copy the link. The link is shown once. The same card lists your handoffs, with each state as a shape and a word, and withdraws one.

On the command line:

```sh
envsync handoff create --address https://envsync.example.org --lifetime 2h --single-open --file secret.txt   # prints the link
envsync handoff open --out got.txt < link.txt                                                              # or ENVSYNC_HANDOFF_LINK
```

`create` needs a personal access key with the `handoffs:write` permission in `ENVSYNC_ACCESS_KEY`. Text comes from `--file` or standard input, and a link from standard input or `ENVSYNC_HANDOFF_LINK`, never from an option, so neither is in a process list. `open` prints the text, or writes it to a new owner-only file that it never overwrites. No message prints the text or the key.

## What opening does

Opening a link in a browser shows a page that only looks at the handoff, and uses it up only when the person presses **Open this handoff**, so a chat's link preview cannot spend it. A single-open handoff is used up by the first open, even when several arrive together, and its sealed text is erased in the same step.

A link that cannot be opened says why, in different words and shapes: not found, expired, withdrawn, or opened already. The sealed text is erased when it is opened for the last time, and within an hour of expiry otherwise. A marker stays for seven days so the page can say what happened, then is removed.

## Who may

A signed-in person makes handoffs (at most 20 live ones) and only the person who made one can withdraw it; anyone else is told it does not exist. Anyone with the link may open it. Making one without an account is off unless the operator sets `ENVSYNC_PUBLIC_HANDOFF=true`; it then has its own limit of ten an hour for one address. Unknown links are counted per address, so a link cannot be guessed. A handoff made in the dashboard or by a key is recorded in the maker's security record, never with its content.
