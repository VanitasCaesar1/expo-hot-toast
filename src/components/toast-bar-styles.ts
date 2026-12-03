import { StyleSheet } from 'react-native';

export const styles = StyleSheet.create({
  wrapper: {
    width: '100%',
    alignItems: 'center',
  },
  pressable: {
    width: '100%',
    alignItems: 'center',
  },
  surfaceWrap: {
    // Hugs its content, up to `maxWidth`, like react-hot-toast's pill.
    flexShrink: 1,
    // No `overflow: hidden`. Both rungs of GlassSurface round themselves, and
    // clipping here would cut the glass rim.
    flexDirection: 'row',
    alignItems: 'center',
  },
  // The surface hangs from the anchored edge; its height is animated.
  layer: {
    position: 'absolute',
    left: 0,
    right: 0,
  },
  // A list never clamps a surface, so it simply fills.
  layerFill: {
    top: 0,
    bottom: 0,
  },
  layerTop: {
    top: 0,
  },
  layerBottom: {
    bottom: 0,
  },
  content: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  fill: {
    width: '100%',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    // Lets a long message wrap at the surface's maxWidth instead of pushing
    // the close and action buttons out of the toast.
    flexShrink: 1,
  },
  // Exists so `iconStyle` has something to attach to. Without this wrapper the
  // resolved style had nowhere to land and was silently discarded.
  icon: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Behind the front toast of a collapsed stack: the surface's edge shows, its
  // content does not.
  tucked: {
    opacity: 0,
  },
  // Message and description, stacked. Shrinks like the message does.
  texts: {
    flexShrink: 1,
    gap: 2,
  },
  message: {
    // Shrinks (wraps) rather than grows. A `flexGrow` here makes Yoga fill the
    // whole available width in an at-most layout, which defeated the hugging
    // surface and turned every toast into a full-width bar.
    flexShrink: 1,
  },
  close: {
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 15,
    // Never allow the row to squeeze the target away.
    flexShrink: 0,
    marginLeft: 2,
  },
  closePressed: {
    opacity: 0.5,
  },
  action: {
    flexShrink: 0,
    justifyContent: 'center',
    minHeight: 32,
    paddingVertical: 4,
    // A pill rather than a rectangle: an Undo button in the corner of a
    // translucent bar should read as part of the material, not as chrome on it.
    borderRadius: 999,
    borderCurve: 'continuous',
    marginLeft: 2,
  },
  actionPressed: {
    opacity: 0.55,
  },
  actionLabel: {
    fontWeight: '600',
  },
  actionInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  // The message with its count, time or percentage on one line.
  titleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    gap: 6,
  },
  timestamp: {
    fontSize: 13,
    flexShrink: 0,
  },
  centered: {
    textAlign: 'center',
  },
  centeredRow: {
    justifyContent: 'center',
  },
  centeredColumn: {
    alignItems: 'center',
  },
  // The HUD's column: icon, text, buttons, centred.
  actionTonal: {
    paddingVertical: 6,
  },
  trailing: {
    marginLeft: 'auto',
  },
  grow: {
    flexGrow: 1,
  },
  withBar: {
    minWidth: 180,
  },
  inlineBar: {
    marginTop: 8,
  },
  hudText: {
    alignSelf: 'stretch',
  },
  stretch: {
    alignSelf: 'stretch',
  },
  hud: {
    alignItems: 'center',
    gap: 10,
    flexShrink: 1,
  },
  hudButtons: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
  },
  column: {
    flexShrink: 1,
  },
  // The expandable toast's details, under a hairline.
  expanded: {
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});