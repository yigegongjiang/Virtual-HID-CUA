// libvhidio_cg — a minimal native shim for the Bun frontend.
//
// Two things the frontend can't do cleanly through bun:ffi:
//   1. receive a struct return value (CGEventGetLocation returns CGPoint) — used
//      for Path-A cursor reads;
//   2. reverse-map a character to a keystroke on the current keyboard layout
//      (UCKeyTranslate + a virtual-keycode->HID-usage table) — used for
//      layout-aware `type --unicode`.
//
// Build (universal): see scripts/build-native.sh

#include <ApplicationServices/ApplicationServices.h>
#include <Carbon/Carbon.h>
#include <stdint.h>

// --- cursor read ------------------------------------------------------------

// Write the current cursor position (screen coords, top-left origin) into
// out_xy[0]=x, out_xy[1]=y.
void vhidio_cg_cursor_location(double *out_xy) {
  if (!out_xy) return;
  CGEventRef event = CGEventCreate(NULL);
  CGPoint p = CGEventGetLocation(event);
  if (event) CFRelease(event);
  out_xy[0] = p.x;
  out_xy[1] = p.y;
}

// Write the main display bounds in CoreGraphics' global display coordinate
// space. This is the coordinate plane used by CGWarpMouseCursorPosition and
// CGEventGetLocation; on Retina it can differ from physical pixel dimensions.
void vhidio_cg_main_display_bounds(double *out_xywh) {
  if (!out_xywh) return;
  CGRect r = CGDisplayBounds(CGMainDisplayID());
  out_xywh[0] = r.origin.x;
  out_xywh[1] = r.origin.y;
  out_xywh[2] = r.size.width;
  out_xywh[3] = r.size.height;
}

// --- layout-aware character -> keystroke ------------------------------------

// ANSI virtual keycode -> USB HID Keyboard/Keypad usage. Named kVK_* constants
// avoid transcription error; only keys that can produce text are mapped.
static uint16_t vk_to_hid_usage(uint16_t vk) {
  switch (vk) {
    case kVK_ANSI_A: return 0x04; case kVK_ANSI_B: return 0x05;
    case kVK_ANSI_C: return 0x06; case kVK_ANSI_D: return 0x07;
    case kVK_ANSI_E: return 0x08; case kVK_ANSI_F: return 0x09;
    case kVK_ANSI_G: return 0x0a; case kVK_ANSI_H: return 0x0b;
    case kVK_ANSI_I: return 0x0c; case kVK_ANSI_J: return 0x0d;
    case kVK_ANSI_K: return 0x0e; case kVK_ANSI_L: return 0x0f;
    case kVK_ANSI_M: return 0x10; case kVK_ANSI_N: return 0x11;
    case kVK_ANSI_O: return 0x12; case kVK_ANSI_P: return 0x13;
    case kVK_ANSI_Q: return 0x14; case kVK_ANSI_R: return 0x15;
    case kVK_ANSI_S: return 0x16; case kVK_ANSI_T: return 0x17;
    case kVK_ANSI_U: return 0x18; case kVK_ANSI_V: return 0x19;
    case kVK_ANSI_W: return 0x1a; case kVK_ANSI_X: return 0x1b;
    case kVK_ANSI_Y: return 0x1c; case kVK_ANSI_Z: return 0x1d;
    case kVK_ANSI_1: return 0x1e; case kVK_ANSI_2: return 0x1f;
    case kVK_ANSI_3: return 0x20; case kVK_ANSI_4: return 0x21;
    case kVK_ANSI_5: return 0x22; case kVK_ANSI_6: return 0x23;
    case kVK_ANSI_7: return 0x24; case kVK_ANSI_8: return 0x25;
    case kVK_ANSI_9: return 0x26; case kVK_ANSI_0: return 0x27;
    case kVK_Return: return 0x28; case kVK_Tab: return 0x2b;
    case kVK_Space: return 0x2c; case kVK_ANSI_Minus: return 0x2d;
    case kVK_ANSI_Equal: return 0x2e; case kVK_ANSI_LeftBracket: return 0x2f;
    case kVK_ANSI_RightBracket: return 0x30; case kVK_ANSI_Backslash: return 0x31;
    case kVK_ANSI_Semicolon: return 0x33; case kVK_ANSI_Quote: return 0x34;
    case kVK_ANSI_Grave: return 0x35; case kVK_ANSI_Comma: return 0x36;
    case kVK_ANSI_Period: return 0x37; case kVK_ANSI_Slash: return 0x38;
    // JIS-only physical keys (international1/3) — carry _ \ ¥ | on a JIS keyboard
    // and are unreachable via the ANSI keys above. Without them, layout-aware
    // typing on a JIS kbdType can't resolve those chars and silently falls back
    // to the US table, mis-typing them.
    case kVK_JIS_Yen: return 0x89; case kVK_JIS_Underscore: return 0x87;
    default: return 0;
  }
}

// If `codepoint` can be produced by a single keystroke on the current keyboard
// layout, fill *out_usage (HID usage) + *out_modifiers (HID modifier mask:
// shift=0x02, option=0x04) and return 1; otherwise return 0. Characters that
// need an IME (emoji, CJK, ...) return 0 — HID cannot type them.
int vhidio_cg_char_to_keystroke(uint32_t codepoint, uint16_t *out_usage, uint8_t *out_modifiers) {
  if (!out_usage || !out_modifiers) return 0;

  TISInputSourceRef src = TISCopyCurrentKeyboardLayoutInputSource();
  if (!src) return 0;
  CFDataRef data = (CFDataRef)TISGetInputSourceProperty(src, kTISPropertyUnicodeKeyLayoutData);
  if (!data) {
    CFRelease(src);
    return 0;
  }
  const UCKeyboardLayout *layout = (const UCKeyboardLayout *)CFDataGetBytePtr(data);
  UInt32 kbdType = LMGetKbdType();

  // Carbon event-modifier flags and the matching HID mask, in preference order
  // (prefer the fewest modifiers). UCKeyTranslate wants the high byte.
  const struct {
    UInt32 carbon;
    uint8_t hid;
  } combos[] = {
    {0, 0},
    {shiftKey, 0x02},
    {optionKey, 0x04},
    {optionKey | shiftKey, 0x06},
  };

  int found = 0;
  for (int ci = 0; ci < 4 && !found; ci++) {
    UInt32 mod_state = (combos[ci].carbon >> 8) & 0xFF;
    for (uint16_t vk = 0; vk <= 127 && !found; vk++) {
      uint16_t usage = vk_to_hid_usage(vk);
      if (usage == 0) continue;
      UInt32 dead_key_state = 0;
      UniChar chars[8];
      UniCharCount len = 0;
      OSStatus st = UCKeyTranslate(layout, vk, kUCKeyActionDown, mod_state, kbdType,
                                   kUCKeyTranslateNoDeadKeysBit, &dead_key_state, 8, &len, chars);
      if (st != noErr || len != 1) continue;
      if ((uint32_t)chars[0] == codepoint) {
        *out_usage = usage;
        *out_modifiers = combos[ci].hid;
        found = 1;
      }
    }
  }

  CFRelease(src);
  return found;
}
