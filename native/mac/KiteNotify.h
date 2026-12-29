#import <stdbool.h>

/** Starts listening for clicks. Has to come before the app has finished launching, or the click that started it is lost. */
void kite_notify_start(void (*opened)(const char *about));
/** 0: nobody was asked yet, 1: allowed, 2: not allowed. With `ask`, the system asks if it hasn't before. Waits for the answer. */
int kite_notify_permission(bool ask);
/** `about` comes back when someone clicks on the notification. */
void kite_notify_show(const char *title, const char *body, const char *room, const char *about);
/** Takes back what's shown for this chat, or for all of them without one. */
void kite_notify_clear(const char *room);
