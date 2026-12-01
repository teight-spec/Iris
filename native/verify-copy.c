// Inspect one user-selected file. stdin is the path; stdout never contains a path or file bytes.
#include <CommonCrypto/CommonDigest.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>

#define MAX_BYTES (1024 * 1024)

static bool local_disk(const struct statfs *fs) {
    return (fs->f_flags & MNT_LOCAL) && !(fs->f_flags & MNT_AUTOMOUNTED) &&
           (!strcmp(fs->f_fstypename, "apfs") || !strcmp(fs->f_fstypename, "hfs") ||
            !strcmp(fs->f_fstypename, "msdos") || !strcmp(fs->f_fstypename, "exfat"));
}

// MNT_NOWAIT inspects the cached mount table without asking a server for fresh stats.
static bool cached_local_mount(const char *path) {
    struct statfs *mounts = NULL;
    int count = getmntinfo(&mounts, MNT_NOWAIT);
    const struct statfs *best = NULL;
    size_t longest = 0;
    for (int i = 0; i < count; i++) {
        const char *name = mounts[i].f_mntonname;
        size_t n = strlen(name);
        if (n > longest && strncmp(path, name, n) == 0 &&
            (n == 1 || path[n] == '/' || path[n] == '\0')) {
            longest = n;
            best = &mounts[i];
        }
    }
    return best && local_disk(best);
}

static bool same_file(const struct stat *a, const struct stat *b) {
    return S_ISREG(b->st_mode) && !(b->st_flags & SF_DATALESS) && a->st_dev == b->st_dev &&
           a->st_ino == b->st_ino && a->st_size == b->st_size &&
           a->st_mtimespec.tv_sec == b->st_mtimespec.tv_sec && a->st_mtimespec.tv_nsec == b->st_mtimespec.tv_nsec &&
           a->st_ctimespec.tv_sec == b->st_ctimespec.tv_sec && a->st_ctimespec.tv_nsec == b->st_ctimespec.tv_nsec;
}

static const char *inspect(const char *path, long expected, char hex[65]) {
    if (setiopolicy_np(IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_PROCESS,
                       IOPOL_MATERIALIZE_DATALESS_FILES_OFF) ||
        setiopolicy_np(IOPOL_TYPE_VFS_TRIGGER_RESOLVE, IOPOL_SCOPE_PROCESS, IOPOL_VFS_TRIGGER_RESOLVE_OFF) ||
        !cached_local_mount(path)) return "unavailable";

    const int flags = O_NONBLOCK | O_CLOEXEC | O_NOFOLLOW_ANY;
    int meta = open(path, O_EVTONLY | flags);
    if (meta < 0) return errno == ENOENT ? "missing" : "unavailable";
    struct stat before, after;
    struct statfs volume;
    bool regular = fstat(meta, &before) == 0 && S_ISREG(before.st_mode) && !(before.st_flags & SF_DATALESS) &&
                   fstatfs(meta, &volume) == 0 && local_disk(&volume);
    close(meta);
    if (!regular) return "unavailable";

    int fd = open(path, O_RDONLY | flags);
    if (fd < 0) return errno == ENOENT ? "missing" : "unavailable";
    const char *out = "unavailable";
    if (fstat(fd, &after) || !same_file(&before, &after) || fstatfs(fd, &volume) || !local_disk(&volume)) goto done;
    if (before.st_size != expected) {
        out = "different";
    } else {
        unsigned char *bytes = malloc((size_t)expected + 1);
        if (!bytes) goto done;
        size_t used = 0;
        ssize_t n;
        while (used <= (size_t)expected && (n = read(fd, bytes + used, (size_t)expected + 1 - used)) > 0)
            used += (size_t)n;
        if (used == (size_t)expected && n == 0) {
            unsigned char digest[CC_SHA256_DIGEST_LENGTH];
            CC_SHA256(bytes, (CC_LONG)used, digest);
            for (size_t i = 0; i < sizeof(digest); i++) snprintf(hex + i * 2, 3, "%02x", digest[i]);
            out = hex;
        }
        free(bytes);
    }
    if (fstat(fd, &after) || !same_file(&before, &after)) out = "unavailable";
    int at_path = open(path, O_EVTONLY | flags);
    if (at_path < 0) out = "unavailable";
    else {
        if (fstat(at_path, &after) || !same_file(&before, &after)) out = "unavailable";
        close(at_path);
    }
done:
    close(fd);
    return out;
}

int main(int argc, char **argv) {
    if (argc != 2) return 2;
    char *end = NULL;
    long expected = strtol(argv[1], &end, 10);
    if (!argv[1][0] || *end || expected < 0 || expected > MAX_BYTES) return 2;
    char path[PATH_MAX + 1], hex[65];
    size_t len = fread(path, 1, sizeof(path), stdin);
    if (!len || len > PATH_MAX - 1 || path[0] != '/' || memchr(path, 0, len) || ferror(stdin)) return 2;
    path[len] = '\0';
    if (strstr(path, "/../") || strstr(path, "/./") || strstr(path, "//")) return 2;
    puts(inspect(path, expected, hex));
    return 0;
}
