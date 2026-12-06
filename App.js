import { useEffect, useRef, useState } from 'react';
import {
  Alert, Animated, FlatList, Image, Modal, PanResponder, Platform, Pressable,
  ScrollView, StyleSheet, Switch, Text, TextInput, View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import Slider from '@react-native-community/slider';
import Svg, { Polyline } from 'react-native-svg';
import { writePdf } from './pdf';
import { secure } from './secure';

const BLUE = '#1d4ed8';
const FOLDERS = ['Work', 'Finance', 'Personal'];
const MODES = ['Document', 'ID card', 'Photo'];
const QUALITY = {
  'Small file': { side: 1400, compress: 0.6, bytes: 0.1 },
  'Balanced (Recommended)': { side: 2200, compress: 0.8, bytes: 0.18 },
  'High quality': { side: 3200, compress: 0.92, bytes: 0.35 },
};

// Rotates, resizes and compresses one picture just before it goes into the PDF.
async function prepare(page, quality) {
  const context = ImageManipulator.manipulate(page.uri);
  if (Math.max(page.width, page.height) > quality.side) {
    context.resize(page.width >= page.height
      ? { width: quality.side, height: null }
      : { width: null, height: quality.side });
  }
  if (page.rotation) context.rotate(page.rotation);
  const rendered = await context.renderAsync();
  const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: quality.compress });
  const file = new File(saved.uri);
  const jpeg = await file.bytes();
  file.delete(); // free storage straight away, so long documents are fine
  return { jpeg, width: saved.width, height: saved.height, signed: page.signed };
}

// Pages marked "merged" share one sheet with the page after them.
function toSheets(list) {
  const sheets = [];
  for (let i = 0; i < list.length; i++) {
    if (list[i].mergeNext && i + 1 < list.length) sheets.push([list[i], list[++i]]);
    else sheets.push([list[i]]);
  }
  return sheets;
}

function Pill({ title, onPress, disabled, primary, active }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      style={[s.pill, active && s.pillActive, primary && s.pillPrimary, disabled && s.disabled]}
    >
      <Text style={[s.pillText, primary && s.white]}>{title}</Text>
    </Pressable>
  );
}

function Select({ label, value, options, onChange }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={s.cell}>
      <Text style={s.label}>{label}</Text>
      <Pressable style={s.field} onPress={() => setOpen(true)}>
        <Text style={s.text} numberOfLines={1}>{value}  ▾</Text>
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={s.shade} onPress={() => setOpen(false)}>
          <View style={s.sheet}>
            {options.map((o) => (
              <Pressable key={o} style={s.choice} onPress={() => { onChange(o); setOpen(false); }}>
                <Text style={[s.text, o === value && s.blue]}>{o}</Text>
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

function Toggle({ label, value, onChange, disabled }) {
  return (
    <View style={s.toggle}>
      <Text style={[s.label, s.flex]}>{label}</Text>
      <Switch value={value} onValueChange={onChange} disabled={disabled}
        trackColor={{ true: BLUE, false: '#d1d5db' }} thumbColor="#fff" />
    </View>
  );
}

function Ink({ lines, width, height }) {
  return (
    <Svg width={width} height={height}>
      {lines.map((line, i) => (
        <Polyline key={i} fill="none" stroke="#047857" strokeWidth={2}
          points={line.map(([x, y]) => `${x * width},${y * height}`).join(' ')} />
      ))}
    </Svg>
  );
}

function SignaturePad({ visible, onDone, onCancel }) {
  const [lines, setLines] = useState([]);
  const W = 300;
  const H = 150;
  const point = (e) => [
    Math.min(1, Math.max(0, e.nativeEvent.locationX / W)),
    Math.min(1, Math.max(0, e.nativeEvent.locationY / H)),
  ];
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => { const p = point(e); setLines((l) => [...l, [p]]); },
    onPanResponderMove: (e) => {
      const p = point(e);
      setLines((l) => [...l.slice(0, -1), [...l[l.length - 1], p]]);
    },
  })).current;
  return (
    <Modal visible={visible} transparent onRequestClose={onCancel}>
      <View style={s.shade}>
        <View style={[s.sheet, s.center]}>
          <Text style={s.label}>Draw your signature</Text>
          <View style={s.pad} {...pan.panHandlers}>
            <View pointerEvents="none"><Ink lines={lines} width={W} height={H} /></View>
          </View>
          <View style={s.toolbar}>
            <Pill title="Clear" onPress={() => setLines([])} />
            <Pill title="Cancel" onPress={onCancel} />
            <Pill title="Use" primary disabled={!lines.length} onPress={() => onDone(lines)} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

function Preview({ page, margin, bw, watermark, opacity, signature, locked }) {
  const [width, setWidth] = useState(0);
  const turned = page && page.rotation % 180 !== 0;
  const landscape = page && (turned ? page.height > page.width : page.width > page.height);
  const paperW = Math.max(0, width - 16);
  const paperH = landscape ? paperW / 1.414 : paperW * 1.414;
  const pad = (margin / (landscape ? 297 : 210)) * paperW;
  const w = Math.max(0, paperW - 2 * pad);
  const h = Math.max(0, paperH - 2 * pad);
  const imageW = turned ? h : w;
  const imageH = turned ? w : h;
  return (
    <View style={s.preview} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {!page ? <Text style={s.muted}>Scan or add a page</Text> : (
        <View style={[s.paper, { width: paperW, height: paperH }]}>
          <View style={[s.margins, { left: pad, top: pad, width: w, height: h }]}>
            <Image source={{ uri: page.uri }} resizeMode="contain" resizeMethod="resize"
              style={{
                position: 'absolute', width: imageW, height: imageH,
                left: (w - imageW) / 2, top: (h - imageH) / 2,
                transform: [{ rotate: `${page.rotation}deg` }],
                filter: bw ? [{ grayscale: 1 }] : [],
              }} />
          </View>
          {!!watermark && (
            <Text numberOfLines={1} adjustsFontSizeToFit
              style={[s.watermark, { opacity, top: paperH / 2 - 14 }]}>{watermark}</Text>
          )}
          {page.signed && (
            <View style={s.signature}><Ink lines={signature} width={70} height={35} /></View>
          )}
          <Text style={s.badge}>P · {page.rotation}°</Text>
          {locked && <Text style={s.lock}>🔒</Text>}
        </View>
      )}
    </View>
  );
}

function ProgressBar({ value, label }) {
  const scale = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(scale, { toValue: value, duration: 250, useNativeDriver: true }).start();
  }, [value, scale]);
  return (
    <View accessibilityRole="progressbar">
      <Text style={[s.text, s.centerText]}>{label} ({Math.round(value * 100)}%)</Text>
      <View style={s.track}>
        <Animated.View style={[s.fill, { transform: [{ scaleX: scale }] }]} />
      </View>
    </View>
  );
}

function Main() {
  const [pages, setPages] = useState([]);
  const [selectedKey, setSelectedKey] = useState(null);
  const [folder, setFolder] = useState('All');
  const [mode, setMode] = useState('Document');
  const [qualityName, setQuality] = useState('Balanced (Recommended)');
  const [bw, setBw] = useState(false);
  const [margin, setMargin] = useState(12);
  const [watermark, setWatermark] = useState('');
  const [opacity, setOpacity] = useState(0.6);
  const [locked, setLocked] = useState(false);
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [signature, setSignature] = useState([]);
  const [signing, setSigning] = useState(false);
  const [progress, setProgress] = useState(null);
  const [results, setResults] = useState([]);
  const counter = useRef(0);
  const busy = progress !== null;

  const visible = folder === 'All' ? pages : pages.filter((p) => p.folder === folder);
  const found = visible.findIndex((p) => p.key === selectedKey);
  const index = found >= 0 ? found : 0;
  const page = visible[index];

  // Any change makes an earlier export out of date.
  useEffect(() => setResults([]),
    [pages, folder, qualityName, bw, margin, watermark, opacity, locked, password, signature]);

  const update = (key, changes) =>
    setPages((all) => all.map((p) => (p.key === key ? { ...p, ...changes } : p)));

  function add(assets) {
    const added = assets.map((a) => {
      counter.current += 1;
      return {
        key: String(counter.current),
        name: a.fileName || `${mode} ${counter.current}`,
        uri: a.uri, width: a.width, height: a.height, mode,
        folder: folder === 'All' ? 'Work' : folder,
        rotation: 0, signed: false, mergeNext: false,
      };
    });
    setPages((all) => [...all, ...added]);
    setSelectedKey(added[0].key);
  }

  async function scan() {
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) return Alert.alert('Camera permission is needed to scan');
      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'], quality: 1, allowsEditing: mode !== 'Photo',
      });
      if (!result.canceled) add(result.assets);
    } catch (e) {
      Alert.alert('Could not open camera', String(e.message || e));
    }
  }

  async function pick() {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'], allowsMultipleSelection: true,
        orderedSelection: true, selectionLimit: 0, quality: 1,
      });
      if (!result.canceled) add(result.assets);
    } catch (e) {
      Alert.alert('Could not open photos', String(e.message || e));
    }
  }

  function move(step) {
    const other = visible[index + step];
    if (!other) return;
    setPages((all) => {
      const next = [...all];
      const a = next.findIndex((p) => p.key === page.key);
      const b = next.findIndex((p) => p.key === other.key);
      [next[a], next[b]] = [next[b], next[a]];
      return next;
    });
    setSelectedKey(page.key);
  }

  function remove() {
    const neighbour = visible[index + 1] || visible[index - 1];
    setPages((all) => all.filter((p) => p.key !== page.key));
    setSelectedKey(neighbour ? neighbour.key : null);
  }

  async function build(list, fileName, label) {
    const sheets = toSheets(list);
    const file = new File(Paths.cache, fileName);
    file.create({ overwrite: true });
    const handle = file.open();
    try {
      await writePdf({
        sheetCount: sheets.length,
        getSheet: async (i) => {
          setProgress({ value: i / sheets.length, label: `${label}${i + 1} of ${sheets.length}` });
          await new Promise((resolve) => setTimeout(resolve, 30));
          const pictures = [];
          for (const p of sheets[i]) pictures.push(await prepare(p, QUALITY[qualityName]));
          return pictures;
        },
        write: async (bytes) => { await handle.writeBytes(bytes); },
        crypto: secure,
        password: locked ? password : '',
        marginMm: margin, watermark, opacity, bw, signature,
      });
    } finally {
      handle.close();
    }
    return { uri: file.uri, name: fileName };
  }

  async function exportPdf(split) {
    if (locked && !/^[\x20-\x7e]{4,}$/.test(password)) {
      return Alert.alert('Password', 'Use at least 4 English letters, numbers or symbols.');
    }
    if (/[^\x20-\x7e]/.test(watermark)) {
      return Alert.alert('Watermark', 'Only English letters, numbers and symbols are supported.');
    }
    setResults([]);
    setProgress({ value: 0, label: 'Starting' });
    try {
      const stamp = Date.now();
      const made = [];
      if (split) {
        made.push(await build(visible.slice(0, index), `part1_${stamp}.pdf`, 'Part 1: page '));
        made.push(await build(visible.slice(index), `part2_${stamp}.pdf`, 'Part 2: page '));
      } else {
        made.push(await build(visible, `document_${stamp}.pdf`, 'Page '));
      }
      setResults(made);
    } catch (e) {
      Alert.alert('Export failed', String(e.message || e));
    } finally {
      setProgress(null);
    }
  }

  async function share(item) {
    try {
      await Sharing.shareAsync(item.uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf' });
    } catch (e) {
      Alert.alert('Could not share', String(e.message || e));
    }
  }

  async function saveToFolder() {
    try {
      const dir = await Directory.pickDirectoryAsync();
      for (const item of results) {
        const target = dir.createFile(item.name, 'application/pdf');
        await target.write(await new File(item.uri).bytes());
      }
      Alert.alert('Saved', results.map((r) => r.name).join('\n'));
    } catch (e) {
      Alert.alert('Not saved', String(e.message || e));
    }
  }

  function toggleSignature(on) {
    update(page.key, { signed: on });
    if (on && !signature.length) setSigning(true);
  }

  const quality = QUALITY[qualityName];
  const estimate = visible.reduce((total, p) => {
    const scale = Math.min(1, quality.side / Math.max(p.width, p.height));
    return total + p.width * p.height * scale * scale * quality.bytes;
  }, 0) / 1048576;

  return (
    <SafeAreaView style={s.screen}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <View style={s.top}>
          <View style={s.previewColumn}>
            <Preview page={page} margin={margin} bw={bw} watermark={watermark}
              opacity={opacity} signature={signature} locked={locked} />
          </View>
          <View style={s.listColumn}>
            <Text style={s.muted}>{folder} ({visible.length}/{pages.length})</Text>
            <FlatList
              nestedScrollEnabled
              data={visible}
              keyExtractor={(item) => item.key}
              renderItem={({ item, index: i }) => (
                <Pressable onPress={() => setSelectedKey(item.key)}
                  style={[s.card, page && item.key === page.key && s.cardActive]}>
                  <Text style={s.text} numberOfLines={1}>{i + 1}. {item.name}</Text>
                  <Text style={s.muted} numberOfLines={1}>
                    {item.folder}{item.signed ? ' · Signed' : ''}{item.mergeNext ? ' · Merged ↓' : ''}
                  </Text>
                </Pressable>
              )}
            />
          </View>
        </View>

        <View style={s.stats}>
          {[
            ['Pages & Folder', `${page ? index + 1 : 0}/${visible.length} · ${page ? page.folder : folder}`],
            ['Est. PDF & Security', `~${estimate.toFixed(2)} MB · ${locked ? 'AES-256' : 'Unlocked'}`],
            ['Paper', 'A4'],
          ].map(([title, value]) => (
            <View key={title} style={[s.flex, s.center]}>
              <Text style={s.muted}>{title}</Text>
              <Text style={[s.text, s.centerText]}>{value}</Text>
            </View>
          ))}
        </View>

        {busy && <ProgressBar {...progress} />}

        <View pointerEvents={busy ? 'none' : 'auto'} style={[s.controls, busy && s.disabled]}>
          <View style={s.toolbar}>
            <Pill title="📷 Scan page" active onPress={scan} />
            <Pill title="＋ Add images" onPress={pick} />
            <Pill title="Split" disabled={!page || index === 0} onPress={() => exportPdf(true)} />
            <Pill title={page?.mergeNext ? 'Unmerge' : 'Merge'}
              disabled={!page || (!page.mergeNext && (index === visible.length - 1
                || visible[index - 1]?.mergeNext || visible[index + 1].mergeNext))}
              onPress={() => update(page.key, { mergeNext: !page.mergeNext })} />
            <Pill title="⟳" disabled={!page}
              onPress={() => update(page.key, { rotation: (page.rotation + 90) % 360 })} />
            <Pill title="↑" disabled={!page || index === 0} onPress={() => move(-1)} />
            <Pill title="↓" disabled={!page || index === visible.length - 1} onPress={() => move(1)} />
            <Pill title="🗑" disabled={!page} onPress={remove} />
            <Pill title="Export PDF" primary disabled={!page} onPress={() => exportPdf(false)} />
          </View>

          {results.map((item) => (
            <Pill key={item.uri} title={`Share ${item.name}`} primary onPress={() => share(item)} />
          ))}
          {results.length > 0 && Platform.OS === 'android' && (
            <Pill title="Save to folder" onPress={saveToFolder} />
          )}

          <View style={s.pair}>
            <Select label="Camera scan mode" value={mode} options={MODES} onChange={setMode} />
            <Select label="Folder organization" value={folder} options={['All', ...FOLDERS]}
              onChange={setFolder} />
          </View>
          <View style={s.pair}>
            {page ? (
              <Select label="This page's folder" value={page.folder} options={FOLDERS}
                onChange={(f) => update(page.key, { folder: f })} />
            ) : <View style={s.cell} />}
            <Select label="PDF quality & compression" value={qualityName}
              options={Object.keys(QUALITY)} onChange={setQuality} />
          </View>

          <Toggle label="Signature on this page" value={!!page?.signed} disabled={!page}
            onChange={toggleSignature} />
          {signature.length > 0 && (
            <Pressable onPress={() => setSigning(true)}>
              <Text style={s.blue}>Redraw signature</Text>
            </Pressable>
          )}
          <Toggle label="B&W scan filter" value={bw} onChange={setBw} />

          <Text style={s.label}>Page margin: {margin} mm</Text>
          <Slider minimumValue={0} maximumValue={30} step={1} value={12}
            onValueChange={setMargin} minimumTrackTintColor={BLUE} thumbTintColor={BLUE} />

          <Text style={s.label}>Watermark stamp</Text>
          <TextInput style={s.field} value={watermark} onChangeText={setWatermark}
            placeholder="e.g. CONFIDENTIAL" placeholderTextColor="#888" maxLength={40} />
          <Text style={s.label}>Opacity: {Math.round(opacity * 100)}%</Text>
          <Slider minimumValue={0.1} maximumValue={1} step={0.05} value={0.6}
            onValueChange={setOpacity} minimumTrackTintColor={BLUE} thumbTintColor={BLUE} />

          <View style={s.divider} />
          <Toggle label="AES-256 password lock" value={locked} onChange={setLocked} />
          {locked && (
            <View>
              <Text style={s.label}>PDF open password</Text>
              <TextInput style={s.field} value={password} onChangeText={setPassword}
                secureTextEntry={!show} autoCapitalize="none" autoCorrect={false} />
              <Pressable onPress={() => setShow(!show)}>
                <Text style={s.blue}>{show ? 'Hide' : 'Show'} password</Text>
              </Pressable>
            </View>
          )}
        </View>
      </ScrollView>
      {signing && (
        <SignaturePad visible
          onDone={(lines) => { setSignature(lines); setSigning(false); }}
          onCancel={() => {
            setSigning(false);
            if (!signature.length && page) update(page.key, { signed: false });
          }} />
      )}
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <Main />
    </SafeAreaProvider>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f8f9fb' },
  content: { padding: 12, gap: 12 },
  controls: { gap: 10 },
  flex: { flex: 1 },
  center: { alignItems: 'center' },
  centerText: { textAlign: 'center' },
  top: { flexDirection: 'row', gap: 10, height: 300 },
  previewColumn: { flex: 3, backgroundColor: '#f1f1f5', borderRadius: 14, overflow: 'hidden' },
  preview: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  paper: { backgroundColor: '#fff', elevation: 3, maxHeight: '100%' },
  margins: { position: 'absolute', borderWidth: 1, borderStyle: 'dashed', borderColor: '#93c5fd' },
  watermark: {
    position: 'absolute', left: 0, right: 0, textAlign: 'center', fontSize: 24,
    fontWeight: '800', color: '#374151', transform: [{ rotate: '-30deg' }],
  },
  signature: { position: 'absolute', right: 6, bottom: 6 },
  badge: {
    position: 'absolute', left: 4, top: 4, backgroundColor: BLUE, color: '#fff',
    borderRadius: 10, paddingHorizontal: 8, fontSize: 11,
  },
  lock: { position: 'absolute', right: 4, top: 4 },
  listColumn: { flex: 2, backgroundColor: '#f1f1f5', borderRadius: 14, padding: 8, gap: 6 },
  card: { borderWidth: 1, borderColor: '#ddd', borderRadius: 10, padding: 8, marginBottom: 6 },
  cardActive: { borderWidth: 2, borderColor: BLUE },
  stats: {
    flexDirection: 'row', borderTopWidth: 1, borderBottomWidth: 1,
    borderColor: '#e5e7eb', paddingVertical: 8,
  },
  toolbar: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  pill: {
    borderWidth: 1, borderColor: '#ddd', borderRadius: 22,
    paddingHorizontal: 14, paddingVertical: 10, alignItems: 'center',
  },
  pillActive: { backgroundColor: '#e8e9ef' },
  pillPrimary: { backgroundColor: BLUE, borderColor: BLUE },
  pillText: { color: '#222', fontWeight: '600' },
  white: { color: '#fff' },
  blue: { color: BLUE, fontWeight: '600' },
  disabled: { opacity: 0.4 },
  pair: { flexDirection: 'row', gap: 12 },
  cell: { flex: 1, gap: 4 },
  label: { color: '#555', fontSize: 15 },
  text: { color: '#111', fontSize: 14 },
  muted: { color: '#666', fontSize: 12 },
  field: { backgroundColor: '#e8e9ef', borderRadius: 10, padding: 12, color: '#111' },
  toggle: { flexDirection: 'row', alignItems: 'center' },
  divider: { height: 1, backgroundColor: '#ddd' },
  shade: { flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: 20 },
  sheet: { backgroundColor: '#fff', borderRadius: 14, padding: 14, gap: 10 },
  choice: { paddingVertical: 12 },
  pad: { width: 300, height: 150, borderWidth: 1, borderColor: '#999' },
  track: { height: 10, borderRadius: 5, backgroundColor: '#e5e7eb', overflow: 'hidden' },
  fill: { height: 10, backgroundColor: BLUE, transformOrigin: 'left' },
});
