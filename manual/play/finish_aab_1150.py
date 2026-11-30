#!/usr/bin/env python3
"""Assemble + sign the Play AAB v1.139.0 / versionCode 1150.

Base module is rebuilt from proto-play-1150.apk (build_aab.py's
build_base logic, unchanged); the three artwork pack modules are the
exact zips that shipped in 1.130.10 / 1.130.11 (per-pack manifests,
verified in the slab-flip build report) — the artwork did not change.
"""
import os
import subprocess
import sys
import zipfile

PLAY = "/home/hatch/workspace/vault-x-apk/manual/play"
RELEASE = "/home/hatch/workspace/vault-x-apk/release"
JAVA = "/home/hatch/workspace/vault-x-apk/toolchain/jdk17/bin/java"
JARSIGNER = "/home/hatch/workspace/vault-x-apk/toolchain/jdk17/bin/jarsigner"
BUNDLETOOL = "/home/hatch/workspace/vault-x-apk/toolchain/bundletool-all-1.18.1.jar"
KEYSTORE = RELEASE + "/vaultx-release.keystore"
PROTO = PLAY + "/proto-play-1150.apk"
MODDIR = PLAY + "/modules-1150"
OUT_AAB = RELEASE + "/Vault-X-1.139.0.aab"
PACKS = ["artwork_pack_1", "artwork_pack_2", "artwork_pack_3"]


def build_base():
    os.makedirs(MODDIR, exist_ok=True)
    src = zipfile.ZipFile(PROTO)
    out = zipfile.ZipFile(MODDIR + "/base.zip", "w", zipfile.ZIP_DEFLATED)
    n = 0
    for info in src.infolist():
        name = info.filename
        if name.endswith("/"):
            continue
        if name == "AndroidManifest.xml":
            dest = "manifest/AndroidManifest.xml"
        elif name == "classes.dex":
            dest = "dex/classes.dex"
        else:
            dest = name
        data = src.read(name)
        zi = zipfile.ZipInfo(dest, date_time=(1980, 1, 1, 0, 0, 0))
        zi.compress_type = zipfile.ZIP_DEFLATED
        out.writestr(zi, data)
        n += 1
    out.close()
    src.close()
    print("base.zip: %d entries" % n)


def main():
    build_base()
    modules = ",".join([MODDIR + "/base.zip"] +
                       [PLAY + "/modules/%s.zip" % p for p in PACKS])
    tmpdir = PLAY + "/jtmp"
    os.makedirs(tmpdir, exist_ok=True)
    if os.path.exists(OUT_AAB):
        print("output already exists, bundletool would refuse: " + OUT_AAB)
        sys.exit(1)
    cmd = [JAVA, "-Djava.io.tmpdir=" + tmpdir, "-jar", BUNDLETOOL, "build-bundle",
           "--modules=" + modules, "--output=" + OUT_AAB]
    print("bundletool build-bundle ...")
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        print(r.stdout)
        print(r.stderr)
        sys.exit(1)
    with open(RELEASE + "/keystore-password.txt") as fh:
        pw = fh.read().strip()
    cmd = [JARSIGNER, "-keystore", KEYSTORE, "-storepass", pw,
           "-keypass", pw, "-sigalg", "SHA256withRSA", "-digestalg", "SHA-256",
           OUT_AAB, "vaultx-release"]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        print(r.stdout)
        print(r.stderr)
        sys.exit(1)
    print("signed AAB: %s (%d bytes)" % (OUT_AAB, os.path.getsize(OUT_AAB)))


if __name__ == "__main__":
    main()
