// Notifications on the Mac. Tauri's plugin shows them too, but it doesn't say when one was clicked, and can't take them back.
#import "KiteNotify.h"
@import Foundation;
@import UserNotifications;

@interface KiteNotifyDelegate : NSObject <UNUserNotificationCenterDelegate>
@property(nonatomic) void (*opened)(const char *);
@property(nonatomic) void (*answered)(const char *, const char *, const char *);
@end

@implementation KiteNotifyDelegate
- (void)userNotificationCenter:(UNUserNotificationCenter *)center didReceiveNotificationResponse:(UNNotificationResponse *)response withCompletionHandler:(void (^)(void))done {
    NSString *about = response.notification.request.content.userInfo[@"about"];
    NSString *action = response.actionIdentifier;
    if ([about isKindOfClass:NSString.class]) {
        if ([action isEqualToString:UNNotificationDefaultActionIdentifier]) self.opened(about.UTF8String);
        else if ([@[@"reply", @"read"] containsObject:action]) {
            NSString *text = [response isKindOfClass:UNTextInputNotificationResponse.class] ? ((UNTextInputNotificationResponse *)response).userText : @"";
            self.answered(action.UTF8String, text.UTF8String, about.UTF8String);
        }
    }
    done();
}
// Kite only sends one when nobody is looking, although it may still be the app in front.
- (void)userNotificationCenter:(UNUserNotificationCenter *)center willPresentNotification:(UNNotification *)notification withCompletionHandler:(void (^)(UNNotificationPresentationOptions))done {
    done(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList);
}
@end

/** Nil when the program runs outside of an app, as with `tauri dev`. The system would throw. */
static UNUserNotificationCenter *center(void) {
    return [NSBundle.mainBundle.bundlePath.pathExtension isEqualToString:@"app"] ? UNUserNotificationCenter.currentNotificationCenter : nil;
}

void kite_notify_start(void (*opened)(const char *), void (*answered)(const char *, const char *, const char *)) {
    static KiteNotifyDelegate *delegate; // The center doesn't keep it.
    delegate = [KiteNotifyDelegate new];
    delegate.opened = opened;
    delegate.answered = answered;
    center().delegate = delegate;
    UNNotificationAction *read = [UNNotificationAction actionWithIdentifier:@"read" title:@"Mark as Read" options:UNNotificationActionOptionNone];
    UNNotificationAction *reply = [UNTextInputNotificationAction actionWithIdentifier:@"reply" title:@"Reply" options:UNNotificationActionOptionNone textInputButtonTitle:@"Send" textInputPlaceholder:@"Message"];
    [center() setNotificationCategories:[NSSet setWithObjects:
        [UNNotificationCategory categoryWithIdentifier:@"reply" actions:@[reply, read] intentIdentifiers:@[] options:UNNotificationCategoryOptionNone],
        [UNNotificationCategory categoryWithIdentifier:@"read" actions:@[read] intentIdentifiers:@[] options:UNNotificationCategoryOptionNone], nil]];
}

int kite_notify_permission(bool ask) {
    UNUserNotificationCenter *c = center();
    if (!c) return 2;
    dispatch_semaphore_t answered = dispatch_semaphore_create(0);
    if (ask) {
        [c requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionBadge | UNAuthorizationOptionSound completionHandler:^(BOOL granted, NSError *error) { dispatch_semaphore_signal(answered); }];
        dispatch_semaphore_wait(answered, DISPATCH_TIME_FOREVER);
    }
    __block UNAuthorizationStatus status = UNAuthorizationStatusNotDetermined;
    [c getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *s) {
        status = s.authorizationStatus;
        dispatch_semaphore_signal(answered);
    }];
    dispatch_semaphore_wait(answered, DISPATCH_TIME_FOREVER);
    return status == UNAuthorizationStatusNotDetermined ? 0 : status == UNAuthorizationStatusDenied ? 2 : 1;
}

void kite_notify_show(const char *title, const char *body, const char *room, const char *about, const char *answer) {
    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.title = @(title);
    content.body = @(body);
    content.threadIdentifier = @(room);
    content.userInfo = @{ @"about": @(about) };
    content.categoryIdentifier = @(answer);
    [center() addNotificationRequest:[UNNotificationRequest requestWithIdentifier:NSUUID.UUID.UUIDString content:content trigger:nil] withCompletionHandler:^(NSError *error) {
        if (error) NSLog(@"Couldn't show a notification: %@", error);
    }];
}

void kite_notify_clear(const char *room) {
    UNUserNotificationCenter *c = center();
    if (!room) return [c removeAllDeliveredNotifications];
    NSString *id = @(room);
    [c getDeliveredNotificationsWithCompletionHandler:^(NSArray<UNNotification *> *shown) {
        NSMutableArray<NSString *> *gone = [NSMutableArray new];
        for (UNNotification *n in shown) if ([n.request.content.threadIdentifier isEqualToString:id]) [gone addObject:n.request.identifier];
        if (gone.count) [c removeDeliveredNotificationsWithIdentifiers:gone];
    }];
}
