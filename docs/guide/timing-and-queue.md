---
title: Timing and the queue
description: Durations, the visible limit, what happens to extra toasts, and deduplication.
group: Guides
order: 5
---

## Durations

| Type | Default |
|---|---|
| `toast()`, `toast.error()`, `toast.custom()` | 4000 ms |
| `toast.success()` | 4000 ms |
| `toast.loading()` | until it is updated or dismissed |

Set `duration` to a number of milliseconds, or to a preset:

```tsx
toast('Copied', { duration: 'short' });          // 2000 ms
toast('Link expires in 24 hours', { duration: 'long' });  // 4500 ms
toast('Reconnecting…', { duration: 'infinite' }); // until dismissed
toast('Saved', { duration: 3000 });
```

Change the defaults for a whole Toaster, for every type or one type at a time:

```tsx
<Toaster
  toastOptions={{
    duration: 5000,                 // every toast in this Toaster
    success: { duration: 'short' }, // except success toasts
  }}
/>
```

A toast's own options always win over the Toaster's.

### When the clock starts

A toast's time counts from when it appears on screen, not from when you called
`toast()`. A toast that waited in the queue gets its full duration once it
shows.

Time spent paused (pressing and holding a toast, the mouse over one on the
web, an expanded toast, or `<Toaster paused>`) is added back, for the time
the toast was on screen. The queue stays paused until every one of these has
let go. Toasts that would leave together are spread a little apart, the first
shown leaving first, so a stack clears one toast at a time rather than all on
one frame.

Leaving the app pauses the timers too, so a toast fired as someone locks their
phone is still there when they come back. After more than 30 seconds away,
toasts whose time ran out are dropped instead, since what they said is old
news.

## The visible limit

Three toasts show per position, the newest in front. A fourth pushes the
oldest out. On iOS and Android a short-lived toast leaves with the reason
`'overflow'` and does not come back; a loading toast, one with an action, or
one that never times out waits with its timer paused and returns, with its full
time, when there is room. On the web every toast waits like that.

`overflow` sets this per Toaster: `'dismiss'` (the default on iOS and Android)
or `'queue'` (the default on the web).

```tsx
<Toaster overflow="queue" />   // every pushed-out toast waits its turn
<Toaster overflow="dismiss" /> // plain ones leave; loading and Undo wait
```

A dismissed toast gives up its place as soon as it starts to leave, so the next
one moves up while it plays its exit. A HUD, a banner and the island are drawn
elsewhere and have places of their own, so a burst of toasts never pushes an
offline banner off the screen.

Errors, and toasts with `important: true`, don't wait. They show at once, and
the toast that arrived last among those showing makes way: if it is short-lived
and `overflow` is `'dismiss'`, it is dismissed with the reason `'overflow'`;
otherwise it plays its exit, waits with its timer paused, and returns with its
full time, as a loading toast, one with an action, or one that never times out
always does.

```tsx
toast.error('Payment failed');                   // goes ahead of the queue
toast('Card expires soon', { important: true }); // so does this
```

A toast that never times out (a loading toast, `toast.progress()`) holds its
place until you update or dismiss it, so three uploads at once leave others
waiting until one of them ends.

```tsx
<Toaster visibleToasts={5} />
```

## When the queue is full

Up to `maxPending` toasts (10 by default) wait beyond the visible ones at each
position. Past that, one at that position is dropped: it plays its exit and
reports the reason `'overflow'` to its `onDismiss`. `dropPolicy` picks which
one: `'oldest'`, the default, drops the toast that has been there longest,
which has been on screen, so the queue keeps moving and nothing unseen is
lost; `'newest'` drops the latest arrival. With `maxPending={0}` and
`visibleToasts={1}`, the default makes each new toast replace the one showing,
like an Android snackbar.

```tsx
<Toaster
  maxPending={10}
  dropPolicy="oldest" // or 'newest'
/>
```

## Deduplication

Give toasts a `dedupeKey`. A call whose key matches a toast already on screen,
within `dedupeWindowMs` (1000 ms by default) of the last such call, returns
that toast's id instead of adding a second one. The toast shows the count (×3)
and starts its time over, so it stays up for its full duration after the last
repeat.

```tsx
function onSaveError() {
  toast.error('Could not save', { dedupeKey: 'save-error' });
}
```

Call that from a retry loop and one toast shows, not twenty. Because the call
returns the existing id, you can also update the toast you already have:

```tsx
const id = toast('Saving draft…', { dedupeKey: 'draft', dedupeWindowMs: 3000 });
toast.success('Draft saved', { id });
```

A key whose toast has already been dismissed starts a new toast.

## After a toast is dismissed

A dismissed toast stays mounted for its exit animation, then is removed.
`removeDelay` changes how long that is; the default is the exit duration
(400 ms). A shorter value cuts the exit short.
