/// A small language model that runs on this device, on its graphics chip. Shared by the iPhone and the Mac app.
///
/// The model is one file, downloaded when the person asks for it. It's in memory only while kite_model_run works.
/// Every function can be called from any thread.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum { KITE_MODEL_ABSENT = 0, KITE_MODEL_DOWNLOADING = 1, KITE_MODEL_READY = 2 } kite_model_status;

/// `progress` goes from 0 to 1 while downloading.
kite_model_status kite_model_state(double *progress);
int64_t kite_model_bytes(void);
/// Why the last download failed, or NULL. Free it with kite_model_free.
char *kite_model_download_error(void);
void kite_model_download(void);
void kite_model_cancel(void);
/// False when the file couldn't be deleted.
bool kite_model_remove(void);

/// Answers each prompt, one after another. `texts` gets `count` strings, and `error` says what went wrong.
/// Free all of them with kite_model_free. Blocks until it's done.
bool kite_model_run(const char *const *prompts, int count, const char *grammar, int max_tokens, char **texts, char **error);
void kite_model_free(char *text);

#ifdef __OBJC__
/// iOS finished a download while the app was away.
void kite_model_download_events(void (^done)(void));
#endif

#ifdef __cplusplus
}
#endif
