#import <stdbool.h>

/**
 * Starts listening for clicks. Has to come before the app has finished launching, or the click that started it is lost.
 * `answered` hears about what was done on a notification without opening it: "reply" with the words, or "read".
 */
void kite_notify_start(void (*opened)(const char *about), void (*answered)(const char *kind, const char *text, const char *about));
/** 0: nobody was asked yet, 1: allowed, 2: not allowed. With `ask`, the system asks if it hasn't before. Waits for the answer. */
int kite_notify_permission(bool ask);
/** `about` comes back when someone clicks on the notification. `answer` is what can be done on it: "reply", "read" or "". */
void kite_notify_show(const char *title, const char *body, const char *room, const char *about, const char *answer);
/** Takes back what's shown for this chat, or for all of them without one. */
void kite_notify_clear(const char *room);
