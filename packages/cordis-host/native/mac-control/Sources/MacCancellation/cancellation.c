#include "MacCancellation.h"
#include <signal.h>
static volatile sig_atomic_t cancelled = 0;
static void cancel(int number) { cancelled = 1; }
void HDMacInstallCancellation(void) {
    struct sigaction action = {0};
    action.sa_handler = cancel;
    sigemptyset(&action.sa_mask);
    sigaction(SIGTERM, &action, 0);
    sigaction(SIGINT, &action, 0);
}
int HDMacCancelled(void) { return cancelled; }
