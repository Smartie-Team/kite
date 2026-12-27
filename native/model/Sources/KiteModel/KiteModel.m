#import "KiteModel.h"
#import <CommonCrypto/CommonDigest.h>
#import <Foundation/Foundation.h>
#import <TargetConditionals.h>
#import <llama/llama.h>
#import <stdatomic.h>
#if TARGET_OS_IPHONE
#import <UIKit/UIKit.h>
#import <os/proc.h>
#endif

// Gemma 4 E2B by Google, made smaller by the llama.cpp project. Both are under Apache 2.0. Pinned to one version, and the file
// must match its fingerprint.
static NSString *const kURL = @"https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/resolve/2a8538c2e2d4687953a86c422c7c623cfd022880/gemma-4-E2B-it-Q4_0.gguf";
static NSString *const kSHA256 = @"8e30dff3ac4c8434c49a7036fa15564bdbb6044e42bf04550bf1a096ad7e6a52";
static const int64_t kBytes = 2841481184;
/// Set while a download is wanted, so it's found again after a restart.
static NSString *const kWanted = @"kite.model.wanted";

static char *copyText(NSString *s) { return s ? strdup(s.UTF8String ?: "") : NULL; }

#pragma mark - The file

static NSURL *folder(void) {
    NSURL *support = [NSFileManager.defaultManager URLForDirectory:NSApplicationSupportDirectory inDomain:NSUserDomainMask appropriateForURL:nil create:YES error:nil];
    NSURL *dir = [[support URLByAppendingPathComponent:NSBundle.mainBundle.bundleIdentifier ?: @"app.kite.matrix"] URLByAppendingPathComponent:@"Models"];
    [NSFileManager.defaultManager createDirectoryAtURL:dir withIntermediateDirectories:YES attributes:nil error:nil];
    return dir;
}
/// Named after its fingerprint, so a newer model never mixes with an older one.
static NSURL *modelFile(void) { return [folder() URLByAppendingPathComponent:[[kSHA256 substringToIndex:16] stringByAppendingPathExtension:@"gguf"]]; }

/// Models from before an update. Nothing uses them any more.
static void removeOld(void) {
    for (NSURL *file in [NSFileManager.defaultManager contentsOfDirectoryAtURL:folder() includingPropertiesForKeys:nil options:0 error:nil])
        if ([file.pathExtension isEqualToString:@"gguf"] && ![file.lastPathComponent isEqualToString:modelFile().lastPathComponent]) [NSFileManager.defaultManager removeItemAtURL:file error:nil];
}

static bool matches(NSURL *file) {
    NSFileHandle *in = [NSFileHandle fileHandleForReadingFromURL:file error:nil];
    if (!in) return false;
    CC_SHA256_CTX sha;
    CC_SHA256_Init(&sha);
    for (bool more = true; more;) @autoreleasepool {
        NSData *part = [in readDataUpToLength:4 << 20 error:nil];
        more = part.length > 0;
        if (more) CC_SHA256_Update(&sha, part.bytes, (CC_LONG)part.length);
    }
    unsigned char out[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256_Final(out, &sha);
    NSMutableString *hex = [NSMutableString string];
    for (int i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) [hex appendFormat:@"%02x", out[i]];
    return [hex isEqualToString:kSHA256];
}

@interface KiteModelDownload : NSObject <NSURLSessionDownloadDelegate>
@property(class, readonly) KiteModelDownload *shared;
@property(nonatomic, copy) void (^onEvents)(void);
@end

@implementation KiteModelDownload {
    NSURLSession *_session;
    NSURLSessionDownloadTask *_task;
    double _progress;
    NSString *_error;
}
+ (KiteModelDownload *)shared {
    static KiteModelDownload *one;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ one = [KiteModelDownload new]; });
    return one;
}
- (instancetype)init {
    if (!(self = [super init])) return nil;
    removeOld();
#if TARGET_OS_IPHONE
    // iOS carries on with this one while Kite is closed.
    NSURLSessionConfiguration *how = [NSURLSessionConfiguration backgroundSessionConfigurationWithIdentifier:[NSBundle.mainBundle.bundleIdentifier stringByAppendingString:@".model"]];
    how.sessionSendsLaunchEvents = YES;
#else
    NSURLSessionConfiguration *how = NSURLSessionConfiguration.ephemeralSessionConfiguration;
#endif
    NSOperationQueue *queue = [NSOperationQueue new];
    queue.maxConcurrentOperationCount = 1;
    _session = [NSURLSession sessionWithConfiguration:how delegate:self delegateQueue:queue];
    if (![NSUserDefaults.standardUserDefaults boolForKey:kWanted]) return self;
    [_session getTasksWithCompletionHandler:^(NSArray *data, NSArray *up, NSArray<NSURLSessionDownloadTask *> *down) {
        @synchronized(self) {
            if (self->_task) return;
            self->_task = down.firstObject;
            if (!self->_task) [NSUserDefaults.standardUserDefaults removeObjectForKey:kWanted];
        }
    }];
    return self;
}
- (bool)running { return [NSUserDefaults.standardUserDefaults boolForKey:kWanted]; }
- (double)progress { @synchronized(self) { return _progress; } }
- (NSString *)error { @synchronized(self) { return _error; } }
- (void)start {
    @synchronized(self) {
        if (self.running || [NSFileManager.defaultManager fileExistsAtPath:modelFile().path]) return;
        _error = nil;
        _progress = 0;
        NSNumber *space;
        [folder() getResourceValue:&space forKey:NSURLVolumeAvailableCapacityForImportantUsageKey error:nil];
        if (space && space.longLongValue < kBytes + (200 << 20)) {
            _error = @"There isn't enough free space on this device";
            return;
        }
        [NSUserDefaults.standardUserDefaults setBool:YES forKey:kWanted];
        _task = [_session downloadTaskWithURL:[NSURL URLWithString:kURL]];
        _task.countOfBytesClientExpectsToReceive = kBytes;
        [_task resume];
    }
}
- (void)cancel {
    @synchronized(self) {
        [NSUserDefaults.standardUserDefaults removeObjectForKey:kWanted];
        [_task cancel];
        _task = nil;
    }
}
- (void)URLSession:(NSURLSession *)s downloadTask:(NSURLSessionDownloadTask *)t didWriteData:(int64_t)n totalBytesWritten:(int64_t)written totalBytesExpectedToWrite:(int64_t)expected {
    if (written > kBytes) [t cancel];
    @synchronized(self) { _progress = MIN(1, (double)written / kBytes); }
}
- (void)URLSession:(NSURLSession *)s downloadTask:(NSURLSessionDownloadTask *)t didFinishDownloadingToURL:(NSURL *)temp {
    NSInteger status = ((NSHTTPURLResponse *)t.response).statusCode;
    NSString *wrong = nil;
    if (status != 200) wrong = [NSString stringWithFormat:@"The download failed (%ld)", (long)status];
    else if (!matches(temp)) wrong = @"The download doesn't match the official file";
    else @synchronized(self) {
        // Checking takes a few seconds, and someone may have stopped the download meanwhile.
        if (!self.running || (_task && t != _task)) return;
        NSURL *to = modelFile();
        NSError *e;
        [NSFileManager.defaultManager removeItemAtURL:to error:nil];
        if ([NSFileManager.defaultManager moveItemAtURL:temp toURL:to error:&e]) {
            // It can be downloaded again, so backups don't need it.
            [to setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:nil];
        } else wrong = e.localizedDescription;
    }
    @synchronized(self) { _error = wrong; }
}
- (void)URLSession:(NSURLSession *)s task:(NSURLSessionTask *)t didCompleteWithError:(NSError *)e {
    @synchronized(self) {
        if (_task && t != _task) return; // One that was cancelled before this one began.
        if (e && e.code != NSURLErrorCancelled) _error = e.localizedDescription;
        _task = nil;
        [NSUserDefaults.standardUserDefaults removeObjectForKey:kWanted];
    }
}
- (void)URLSessionDidFinishEventsForBackgroundURLSession:(NSURLSession *)s {
    dispatch_async(dispatch_get_main_queue(), ^{
        void (^done)(void) = self.onEvents;
        self.onEvents = nil;
        if (done) done();
    });
}
@end

kite_model_status kite_model_state(double *progress) {
    @autoreleasepool {
        KiteModelDownload *d = KiteModelDownload.shared;
        if (progress) *progress = d.progress;
        if ([NSFileManager.defaultManager fileExistsAtPath:modelFile().path]) return KITE_MODEL_READY;
        return d.running ? KITE_MODEL_DOWNLOADING : KITE_MODEL_ABSENT;
    }
}
int64_t kite_model_bytes(void) { return kBytes; }
char *kite_model_download_error(void) { @autoreleasepool { return copyText(KiteModelDownload.shared.error); } }
void kite_model_download(void) { @autoreleasepool { [KiteModelDownload.shared start]; } }
void kite_model_cancel(void) { @autoreleasepool { [KiteModelDownload.shared cancel]; } }
bool kite_model_remove(void) {
    @autoreleasepool {
        [KiteModelDownload.shared cancel];
        NSURL *file = modelFile();
        return ![NSFileManager.defaultManager fileExistsAtPath:file.path] || [NSFileManager.defaultManager removeItemAtURL:file error:nil];
    }
}
void kite_model_download_events(void (^done)(void)) { KiteModelDownload.shared.onEvents = done; }

#pragma mark - The model

/// iOS doesn't let an app use the graphics chip once it has left the screen.
static atomic_bool away;
/// Room for the longest thing Kite asks. Smaller steps than usual keep the working memory at about 330 MB. The model itself
/// is read straight from its file, and the system can drop those parts whenever it needs the room.
static const int kContext = 1536;

static void onlyErrors(enum ggml_log_level level, const char *text, void *data) {
    if (level == GGML_LOG_LEVEL_ERROR) NSLog(@"llama: %s", text);
}
static void prepare(void) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        llama_log_set(onlyErrors, NULL);
        llama_backend_init();
#if TARGET_OS_IPHONE
        NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
        [center addObserverForName:UIApplicationDidEnterBackgroundNotification object:nil queue:nil usingBlock:^(NSNotification *n) { atomic_store(&away, true); }];
        [center addObserverForName:UIApplicationWillEnterForegroundNotification object:nil queue:nil usingBlock:^(NSNotification *n) { atomic_store(&away, false); }];
#endif
    });
}

static bool add(struct llama_batch_ext *batch, llama_token token, llama_pos at, bool last) {
    int32_t i = llama_batch_ext_add_token(batch, 0, token);
    if (i < 0) return false;
    llama_batch_ext_set_pos(batch, i, &at);
    return !last || llama_batch_ext_set_output_logits(batch, i, true);
}
static NSString *answer(struct llama_context *ctx, const struct llama_vocab *vocab, const char *prompt, const char *grammar, int maxTokens, NSString **wrong) {
    int length = (int)strlen(prompt);
    int count = -llama_tokenize(vocab, prompt, length, NULL, 0, true, true);
    if (count <= 0 || count + maxTokens > kContext) return *wrong = @"The text is too long", nil;
    llama_token *tokens = malloc(sizeof(llama_token) * count);
    llama_tokenize(vocab, prompt, length, tokens, count, true, true);
    llama_memory_clear(llama_get_memory(ctx), true);

    struct llama_sampler *pick = llama_sampler_chain_init(llama_sampler_chain_default_params());
    struct llama_sampler *form = grammar && *grammar ? llama_sampler_init_grammar(vocab, grammar, "root") : NULL;
    if (form) llama_sampler_chain_add(pick, form);
    llama_sampler_chain_add(pick, llama_sampler_init_greedy());

    NSMutableData *out = [NSMutableData data];
    struct llama_batch_ext *batch = llama_batch_ext_init(ctx);
    llama_pos at = 0;
    bool fits = true;
    for (int i = 0; i < count; i++) fits = fits && add(batch, tokens[i], at++, i == count - 1);
    if (!fits) *wrong = @"The text is too long";
    for (int i = 0; fits && i < maxTokens; i++) {
        if (atomic_load(&away)) { *wrong = @"Kite was closed before it was done"; break; }
        if (llama_process(ctx, LLAMA_PROCESS_TYPE_DECODE, batch) != 0) { *wrong = @"The model stopped"; break; }
        llama_token next = llama_sampler_sample(pick, ctx, -1);
        if (llama_vocab_is_eog(vocab, next)) break;
        char piece[256];
        int n = llama_token_to_piece(vocab, next, piece, sizeof piece, 0, false);
        if (n > 0) [out appendBytes:piece length:n];
        llama_batch_ext_clear(batch);
        add(batch, next, at++, true);
    }
    llama_batch_ext_free(batch);
    llama_sampler_free(pick);
    free(tokens);
    // Stopping at the limit can leave half a letter behind.
    while (out.length && ![[NSString alloc] initWithData:out encoding:NSUTF8StringEncoding]) out.length -= 1;
    return *wrong ? nil : [[NSString alloc] initWithData:out encoding:NSUTF8StringEncoding];
}

bool kite_model_run(const char *const *prompts, int count, const char *grammar, int max_tokens, char **texts, char **error) {
    static NSLock *one;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ one = [NSLock new]; });
    *error = NULL;
    for (int i = 0; i < count; i++) texts[i] = NULL;
    [one lock];
    @autoreleasepool {
        NSString *wrong = nil;
        struct llama_model *model = NULL;
        struct llama_context *ctx = NULL;
        prepare();
#if TARGET_OS_IPHONE
        if (os_proc_available_memory() < 500u << 20) wrong = @"There isn't enough free memory. Close some apps and try again.";
#endif
        if (!wrong) {
            struct llama_model_params mp = llama_model_default_params();
            mp.n_gpu_layers = 99;
            model = llama_model_load_from_file(modelFile().fileSystemRepresentation, mp);
            if (!model) wrong = @"The model couldn't be opened. Remove it in Settings and download it again.";
        }
        if (model) {
            struct llama_context_params cp = llama_context_default_params();
            cp.n_ctx = kContext;
            cp.n_batch = kContext;
            cp.n_ubatch = 256;
            cp.no_perf = true;
            ctx = llama_init_from_model(model, cp);
            if (!ctx) wrong = @"There isn't enough free memory. Close some apps and try again.";
        }
        for (int i = 0; ctx && !wrong && i < count; i++) @autoreleasepool {
            NSString *why = nil;
            texts[i] = copyText(answer(ctx, llama_model_get_vocab(model), prompts[i], grammar, max_tokens, &why));
            wrong = why;
        }
        if (ctx) llama_free(ctx);
        if (model) llama_model_free(model);
        if (wrong) {
            for (int i = 0; i < count; i++) { free(texts[i]); texts[i] = NULL; }
            *error = copyText(wrong);
        }
    }
    [one unlock];
    return !*error;
}
void kite_model_free(char *text) { free(text); }
