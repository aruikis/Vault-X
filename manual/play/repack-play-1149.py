#!/usr/bin/env python3
"""Build the Google Play variant's intermediate APK v1.138.0 / 1149 —
the six fixes from Anthony's 1.137.0 acceptance (Nov 30, 2026),
layered on v1.137.0.

Changes vs the 1.137.0 intermediate (manual/play/unsigned-play-1.137.0.apk):
  - assets/public/vaultx-bridge.js: the current bridge
    (bridge/vaultx-bridge.js, Nov 30 2026) stamped
    BUILD_VERSION_CODE 1149, BUILD_VERSION_NAME "1.138.0"
    (flavor stays "play"). Packaged file: manual/play/
    vaultx-bridge-1149.js — byte-identical to the bridge source
    except those two baked constant lines (diff-verified).
    The bridge changes: (1) slabShape serves the bundled comic
    FRONT COVER art (cover-<id>.jpg, imageSource null) instead of
    Anthony's reference slab photos, on every slab surface;
    (2) getAdminStats / getAdminStatsSnapshot and the other
    registry list reads bypass the result cache and force the
    registry loaders fresh on every call (real-time Admin
    refresh); (3) setSectionIntroHidden handler added (it was
    missing entirely — the broken Sealed Hide button) with
    getSectionIntros reading the new device-local intro store;
    (4) a back trap arms on entering a collection sub-view so
    hardware Back from Sealed returns to the previous in-app
    screen instead of exiting the app. All 1.137.0 and earlier
    fixes preserved (asserted below).
  - assets/public/assets/index-*.js (the web bundle): ONE string
    rewritten — the bundle's embedded build marker
    "mycollectibles-build-v1.133.0" -> "mycollectibles-build-v1.138.0"
    (same byte length). This marker is the Settings version label's
    source (APP_VERSION in client/src/version.ts): the bundle was
    built in the 1.133.0 era and repacks never touched it, so
    Settings read "1.133" on 1.137.0 while the app was current.
    The changelog history inside the bundle (its "1.133.0" notes
    key) is NOT the marker string and is asserted untouched.
  - AndroidManifest.xml: versionCode 1148 -> 1149 (typed int edit),
    versionName "1.137.0" -> "1.138.0" (string-pool slot rewrite;
    same length, so the slot size is unchanged).
    REQUEST_INSTALL_PACKAGES must remain ABSENT (asserted).
Everything else is copied byte-for-byte with each entry's original
compression type.
"""
import importlib.util
import struct
import zipfile

BASE = "/home/hatch/workspace/vault-x-apk/manual/play/repack-play-1140.py"
spec = importlib.util.spec_from_file_location("repack_play_1140", BASE)
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)

PLAY = "/home/hatch/workspace/vault-x-apk/manual/play"
SRC = PLAY + "/unsigned-play-1.137.0.apk"
DEX = PLAY + "/dexout-1141/classes.dex"
BRIDGE = PLAY + "/vaultx-bridge-1149.js"
OUT = PLAY + "/unsigned-play-1.138.0.apk"
OLD_VC, NEW_VC = 1148, 1149
OLD_VN, NEW_VN = "1.137.0", "1.138.0"
PERM = "android.permission.REQUEST_INSTALL_PACKAGES"
BRIDGE_ENTRY = "assets/public/vaultx-bridge.js"
OLD_MARKER = b"mycollectibles-build-v1.133.0"
NEW_MARKER = b"mycollectibles-build-v1.138.0"
CHANGELOG_KEY = b'"1.133.0":'


def patch_manifest(data: bytes) -> bytes:
    b = bytearray(data)
    if struct.unpack_from("<H", b, 0)[0] != 0x0003:
        raise SystemExit("not an AXML file")

    # ---- 1. versionName: rewrite its string-pool slot ----------------
    slots = list(base.pool_slots(b, 8))
    targets = [s for s in slots if s[3] == OLD_VN]
    if not targets:
        raise SystemExit("versionName string not found in pool")
    replaced = 0
    for idx, slot_off, slot_size, _value, utf8 in sorted(targets, key=lambda s: -s[1]):
        enc = base.encode_pool_string(NEW_VN, utf8)
        if len(enc) > slot_size:
            raise SystemExit(
                "versionName rewrite would need pool growth: enc=%d slot=%d"
                % (len(enc), slot_size))
        b[slot_off:slot_off + slot_size] = enc + b"\x00" * (slot_size - len(enc))
        replaced += 1

    # ---- 2. walk chunks: versionCode; assert the permission is absent -
    get = None
    perm_idx = None
    off = 8
    patched_vc = False
    perm_elem_found = False
    while off + 8 <= len(b):
        ctype, _, csize = struct.unpack_from("<HHI", b, off)
        if csize == 0:
            break
        if ctype == 0x0001:
            scount, get = base.read_strings(b, off)
            for i in range(scount):
                if get(i) == PERM:
                    perm_idx = i
                    break
        elif ctype == 0x0102:
            name_idx = struct.unpack_from("<I", b, off + 20)[0]
            elem_name = get(name_idx)
            attr_start, attr_size, attr_count = struct.unpack_from("<HHH", b, off + 24)
            if elem_name == "manifest" and not patched_vc:
                for i in range(attr_count):
                    a = off + 16 + attr_start + i * attr_size
                    if get(struct.unpack_from("<I", b, a + 4)[0]) == "versionCode":
                        vtype = b[a + 15]
                        cur = struct.unpack_from("<I", b, a + 16)[0]
                        if vtype != 0x10 or cur != OLD_VC:
                            raise SystemExit(
                                "versionCode attr unexpected: type=%#x val=%d" % (vtype, cur))
                        struct.pack_into("<I", b, a + 16, NEW_VC)
                        patched_vc = True
                        break
            elif elem_name == "uses-permission" and perm_idx is not None:
                for i in range(attr_count):
                    a = off + 16 + attr_start + i * attr_size
                    raw_idx = struct.unpack_from("<I", b, a + 8)[0]
                    data_idx = struct.unpack_from("<I", b, a + 16)[0]
                    if raw_idx == perm_idx and data_idx == perm_idx:
                        perm_elem_found = True
        off += csize
    if not patched_vc:
        raise SystemExit("versionCode attribute not patched")
    if perm_elem_found:
        raise SystemExit("REQUEST_INSTALL_PACKAGES element present — must stay removed")
    print("manifest patched: versionName x%d, versionCode %d -> %d, permission element absent"
          % (replaced, OLD_VC, NEW_VC))
    return bytes(b)


def patch_bundle_marker(data: bytes, entry: str) -> bytes:
    """Rewrite the web bundle's one embedded build-marker string.

    The marker is the Settings version label's source. Exactly one
    occurrence must exist; the changelog history key ("1.133.0":)
    is a different byte string and must survive untouched.
    """
    n = data.count(OLD_MARKER)
    if n != 1:
        raise SystemExit("bundle marker count in %s is %d, expected exactly 1" % (entry, n))
    out = data.replace(OLD_MARKER, NEW_MARKER)
    if len(out) != len(data):
        raise SystemExit("bundle marker rewrite changed the entry length")
    if CHANGELOG_KEY not in out:
        raise SystemExit("changelog history key missing after marker rewrite")
    print("bundle marker rewritten in %s: %s -> %s (changelog history untouched)"
          % (entry, OLD_MARKER.decode(), NEW_MARKER.decode()))
    return out


def main():
    with open(DEX, "rb") as f:
        dex_data = f.read()
    with open(BRIDGE, "rb") as f:
        bridge_data = f.read()
    assert b"BUILD_VERSION_CODE = 1149" in bridge_data
    assert b'BUILD_VERSION_NAME = "1.138.0"' in bridge_data
    assert b'BUILD_FLAVOR = "play"' in bridge_data
    assert b"sealedSetName" in bridge_data
    # v1.133.0 identity machinery must still be present, and the old
    # hard-coded owner collector ID still absent.
    assert b"MC-XFU8-Z5WD" not in bridge_data
    assert b"ensureIdentity" in bridge_data
    assert b"auth_user_id" in bridge_data
    assert b"registercollector" in bridge_data
    assert b"__vxSignOut" in bridge_data
    # v1.136.0 price-load integrity + Settings cleanup markers.
    assert b"incomplete paginated load" in bridge_data
    assert b"unionPriceRows" in bridge_data
    assert b"hideUpdateControl" in bridge_data
    assert b"__VX_HIDE_UPDATE_CONTROL__" in bridge_data
    # v1.137.0 items guard + session-recovery markers.
    assert b"rowsSignature" in bridge_data
    assert b"durableShrinkGet" in bridge_data
    assert b"durableShrinkSet" in bridge_data
    assert b":shrink" in bridge_data
    # v1.135.0 Cold Foil pocket fix markers.
    assert b"pocketsOfBridge" in bridge_data
    assert b"adjustpocketcount" in bridge_data
    assert b"CHASE_RARITY" in bridge_data
    assert b"FOIL_ONLY_QUEST_REPRINT_UIDS" in bridge_data
    assert b"sbVXWrite" in bridge_data
    # v1.134.0 load-speed fix markers.
    assert b"paginateAll" in bridge_data
    assert b"loadDurable" in bridge_data
    assert b"vx_dcache_v1:" in bridge_data
    assert b"authFlight" in bridge_data
    # v1.138.0 markers: slab cover art, real-time registry reads,
    # section-intro write path, back trap.
    assert b"art.cover" in bridge_data
    assert b'"./assets/" + art.slab' not in bridge_data
    assert b"setsectionintrohidden" in bridge_data
    assert b"vx_section_intros" in bridge_data
    assert b"FRESH_REGISTRY_ACTIONS" in bridge_data
    assert b"forceFreshRegistry" in bridge_data
    assert b"__VX_BACK_TRAP__" in bridge_data
    assert b"VX_BACK_VIEWS" in bridge_data
    # The fixed dex must carry the library R classes whose absence
    # crashed 1.130.10.
    assert b"Lcom/getcapacitor/android/R$layout;" in dex_data
    assert b"Landroidx/appcompat/R$styleable;" in dex_data

    zin = zipfile.ZipFile(SRC)
    names = zin.namelist()
    if len(names) != len(set(names)):
        raise SystemExit("duplicate entries in source")
    if BRIDGE_ENTRY not in names:
        raise SystemExit("bridge entry missing from source")
    # The 1.137.0 intermediate's dex must already be the fixed merged
    # dex; swapping in the identical file is then a no-op safeguard.
    src_dex = zin.read("classes.dex")
    if src_dex != dex_data:
        raise SystemExit("source intermediate dex differs from dexout-1141 — stop and investigate")
    # Exactly one bundle entry may carry the build marker.
    bundle_entries = [n for n in names
                      if n.startswith("assets/public/assets/index-") and n.endswith(".js")]
    marker_entries = [n for n in bundle_entries if OLD_MARKER in zin.read(n)]
    if len(marker_entries) != 1:
        raise SystemExit("expected exactly 1 bundle entry with the build marker, found %d"
                         % len(marker_entries))
    bundle_entry = marker_entries[0]

    zout = zipfile.ZipFile(OUT, "w")
    changed = []
    for info in zin.infolist():
        name = info.filename
        data = zin.read(name)
        if name == "AndroidManifest.xml":
            data = patch_manifest(data)
            changed.append(name)
        elif name == "classes.dex":
            data = dex_data
            changed.append(name)
        elif name == BRIDGE_ENTRY:
            data = bridge_data
            changed.append(name)
        elif name == bundle_entry:
            data = patch_bundle_marker(data, name)
            changed.append(name)
        ni = zipfile.ZipInfo(name, date_time=info.date_time)
        ni.compress_type = info.compress_type
        ni.external_attr = info.external_attr
        ni.create_system = info.create_system
        zout.writestr(ni, data)
    zout.close()
    zin.close()
    print("wrote %s (%d entries changed: %s)" % (OUT, len(changed), ", ".join(changed)))


if __name__ == "__main__":
    main()
