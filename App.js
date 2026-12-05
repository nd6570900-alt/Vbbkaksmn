import { useEffect, useRef, useState } from 'react';
import {
  Alert, Animated, FlatList, Image, Platform, Pressable,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { buildPdf } from './pdf';

const MAX_SIDE = 2500; // keeps memory use and file size reasonable

// Re-encode each picture: applies camera rotation and shrinks very large photos.
async function prepare(asset) {
  const context = ImageManipulator.manipulate(asset.uri);
  if (Math.max(asset.width, asset.height) > MAX_SIDE) {
    context.resize(asset.width >= asset.height
      ? { width: MAX_SIDE, height: null }
      : { width: null, height: MAX_SIDE });
  }
  const rendered = await context.renderAsync();
  // JPEG is far quicker than PNG to put into a PDF on a phone.
  const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.9 });
  const bytes = await new File(saved.uri).bytes();
  return { bytes, type: 'jpg' };
}

// The bar animates on the native side, so it stays smooth while JavaScript is busy.
function ProgressBar({ value, label }) {
  const scale = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(scale, { toValue: value, duration: 250, useNativeDriver: true }).start();
  }, [value, scale]);
  return (
    <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(value * 100) }}>
      <Text style={s.progressText}>{label} ({Math.round(value * 100)}%)</Text>
      <View style={s.track}>
        <Animated.View style={[s.fill, { transform: [{ scaleX: scale }] }]} />
      </View>
    </View>
  );
}

const cleanName = (n) => (n.replace(/[\\/:*?"<>|]/g, '').trim() || 'images') + '.pdf';

function Button({ title, onPress, disabled, secondary }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      style={[s.button, secondary && s.secondary, disabled && s.disabled]}
    >
      <Text style={[s.buttonText, secondary && s.secondaryText]}>{title}</Text>
    </Pressable>
  );
}

function Main() {
  const [images, setImages] = useState([]);
  const [pageSize, setPageSize] = useState('a4');
  const [name, setName] = useState('images');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ value: 0, label: '' });
  const [pdf, setPdf] = useState(null); // { uri, name }

  const change = (next) => { setImages(next); setPdf(null); };

  async function pick() {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        orderedSelection: true,
        quality: 1,
      });
      if (result.canceled) return;
      change([
        ...images,
        ...result.assets.map((a, i) => ({ ...a, key: `${Date.now()}-${i}` })),
      ]);
    } catch (e) {
      Alert.alert('Could not open photos', String(e.message || e));
    }
  }

  function moveUp(i) {
    const next = [...images];
    [next[i - 1], next[i]] = [next[i], next[i - 1]];
    change(next);
  }

  async function convert() {
    setProgress({ value: 0, label: 'Starting' });
    setBusy(true);
    try {
      const prepared = [];
      const total = images.length;
      for (const [i, asset] of images.entries()) { // one at a time
        setProgress({ value: (0.8 * i) / total, label: `Processing image ${i + 1} of ${total}` });
        prepared.push(await prepare(asset));
      }
      const bytes = await buildPdf(prepared, pageSize, (i) =>
        setProgress({ value: 0.8 + (0.15 * i) / total, label: `Adding page ${i + 1} of ${total}` }));
      setProgress({ value: 0.95, label: 'Saving PDF' });
      const fileName = cleanName(name);
      const file = new File(Paths.cache, fileName);
      file.create({ overwrite: true });
      await file.write(bytes);
      setPdf({ uri: file.uri, name: fileName });
    } catch (e) {
      Alert.alert('Conversion failed', String(e.message || e));
    } finally {
      setBusy(false);
    }
  }

  async function share() {
    try {
      await Sharing.shareAsync(pdf.uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf' });
    } catch (e) {
      Alert.alert('Could not share', String(e.message || e));
    }
  }

  async function saveToFolder() {
    try {
      const dir = await Directory.pickDirectoryAsync();
      const target = dir.createFile(pdf.name, 'application/pdf');
      await target.write(await new File(pdf.uri).bytes());
      Alert.alert('Saved', pdf.name);
    } catch (e) {
      Alert.alert('Not saved', String(e.message || e));
    }
  }

  return (
    <SafeAreaView style={s.screen}>
      <Text style={s.title}>Image to PDF</Text>
      <Button title="Add JPG / PNG images" onPress={pick} disabled={busy} secondary />

      <FlatList
        style={s.list}
        data={images}
        keyExtractor={(item) => item.key}
        ListEmptyComponent={<Text style={s.empty}>No images yet.</Text>}
        renderItem={({ item, index }) => (
          <View style={s.row}>
            <Image source={{ uri: item.uri }} style={s.thumb} resizeMethod="resize" />
            <Text style={s.rowText}>Page {index + 1}</Text>
            <Pressable disabled={busy || index === 0} onPress={() => moveUp(index)} hitSlop={10}>
              <Text style={[s.link, index === 0 && s.disabled]}>Move up</Text>
            </Pressable>
            <Pressable
              disabled={busy}
              onPress={() => change(images.filter((x) => x.key !== item.key))}
              hitSlop={10}
            >
              <Text style={[s.link, s.remove]}>Remove</Text>
            </Pressable>
          </View>
        )}
      />

      <View style={s.options}>
        {[['a4', 'A4 pages'], ['fit', 'Fit to image']].map(([value, label]) => (
          <View key={value} style={s.option}>
            <Button
              title={label}
              secondary={pageSize !== value}
              disabled={busy}
              onPress={() => { setPageSize(value); setPdf(null); }}
            />
          </View>
        ))}
      </View>

      <TextInput
        style={s.input}
        value={name}
        onChangeText={(t) => { setName(t); setPdf(null); }}
        placeholder="File name"
        editable={!busy}
      />

      {busy ? <ProgressBar {...progress} /> : (
        <Button title="Create PDF" onPress={convert} disabled={!images.length} />
      )}
      {pdf && !busy && <Button title="Share / Save PDF" onPress={share} />}
      {pdf && !busy && Platform.OS === 'android' && (
        <Button title="Save to folder" onPress={saveToFolder} secondary />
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
  screen: { flex: 1, padding: 16, gap: 10, backgroundColor: '#fff' },
  title: { fontSize: 28, fontWeight: '700', color: '#111' },
  list: { flex: 1 },
  empty: { textAlign: 'center', marginTop: 40, color: '#666' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 },
  thumb: { width: 56, height: 56, borderRadius: 8, backgroundColor: '#eee' },
  rowText: { flex: 1, fontSize: 16, color: '#111' },
  link: { color: '#1d4ed8', fontSize: 15 },
  remove: { color: '#b91c1c' },
  options: { flexDirection: 'row', gap: 10 },
  option: { flex: 1 },
  input: { borderWidth: 1, borderColor: '#ccc', borderRadius: 10, padding: 12, color: '#111' },
  button: {
    backgroundColor: '#1d4ed8', borderWidth: 1, borderColor: '#1d4ed8',
    borderRadius: 10, padding: 14, alignItems: 'center',
  },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  secondary: { backgroundColor: '#fff' },
  secondaryText: { color: '#1d4ed8' },
  disabled: { opacity: 0.4 },
  progressText: { textAlign: 'center', marginBottom: 8, color: '#111' },
  track: { height: 10, borderRadius: 5, backgroundColor: '#e5e7eb', overflow: 'hidden' },
  fill: { height: 10, backgroundColor: '#1d4ed8', transformOrigin: 'left' },
});
