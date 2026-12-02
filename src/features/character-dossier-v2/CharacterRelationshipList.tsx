import { KeyboardAwareTextInput as TextInput } from '@/components/ui/KeyboardAwareScrollView';
import type { NovelCastCharacter, NovelCharacterRelationship } from '@/types/tavern';
import { generateId } from '@/utils/helpers';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';

type Palette = {
  text: string;
  muted: string;
  border: string;
  accent: string;
  surface: string;
};

type Props = {
  characterId: string;
  relationships: NovelCharacterRelationship[];
  characters: Pick<NovelCastCharacter, 'id' | 'name' | 'aliases'>[];
  onChange?: (relationships: NovelCharacterRelationship[]) => void;
  onCreateCharacter?: (name: string) => void;
  palette: Palette;
};

const PAGE_SIZE = 6;

function normalize(value: string) {
  return value.trim().toLocaleLowerCase();
}

function resolveCharacterName(
  value: string,
  characters: Props['characters'],
) {
  const key = normalize(value);
  const match = characters.find((character) => [character.id, character.name, ...(character.aliases ?? [])]
    .some((item) => normalize(item) === key));
  return match?.name.trim() || value;
}

function characterSearchValues(value: string, characters: Props['characters']) {
  const key = normalize(value);
  const match = characters.find((character) => [character.id, character.name, ...(character.aliases ?? [])]
    .some((item) => normalize(item) === key));
  return match ? [match.name, ...(match.aliases ?? [])] : [value];
}

export function CharacterRelationshipList({ characterId, relationships, characters, onChange, onCreateCharacter, palette }: Props) {
  const { width } = useWindowDimensions();
  const compact = width < 760;
  const writable = Boolean(onChange);
  const liveRelationships = useMemo(() => relationships.filter((item) => !item.deleted), [relationships]);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filteredRelationships = useMemo(() => {
    const needle = normalize(query);
    return needle
      ? liveRelationships.filter((item) => item.id === expandedId || [
          ...characterSearchValues(item.fromCharacter === characterId ? item.toCharacter : item.fromCharacter, characters),
          item.relation,
          item.description,
        ].some((value) => normalize(value).includes(needle)))
      : liveRelationships;
  }, [characterId, characters, expandedId, liveRelationships, query]);

  const pageCount = Math.max(1, Math.ceil(filteredRelationships.length / PAGE_SIZE));
  const activeIndex = expandedId
    ? filteredRelationships.findIndex((item) => item.id === expandedId)
    : -1;
  const currentPage = activeIndex >= 0
    ? Math.floor(activeIndex / PAGE_SIZE)
    : Math.min(page, pageCount - 1);
  const visibleRelationships = filteredRelationships.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);

  function updateRelation(id: string, patch: Partial<NovelCharacterRelationship>) {
    onChange?.(relationships.map((item) => item.id === id ? { ...item, ...patch } : item));
  }

  function removeRelation(id: string) {
    onChange?.(relationships.filter((item) => item.id !== id));
    setExpandedId(null);
  }

  function addRelation() {
    setQuery('');
    const blank = liveRelationships.find((item) => item.fromCharacter === characterId && !item.toCharacter.trim() && !item.relation.trim());
    if (blank) {
      setExpandedId(blank.id);
      return;
    }
    const relation: NovelCharacterRelationship = {
      id: generateId('relation'),
      fromCharacter: characterId,
      toCharacter: '',
      relation: '',
      description: '',
      atChapter: 0,
    };
    onChange?.([...relationships, relation]);
    setPage(Math.floor(liveRelationships.length / PAGE_SIZE));
    setExpandedId(relation.id);
  }

  function otherCharacter(relation: NovelCharacterRelationship) {
    return resolveCharacterName(relation.fromCharacter === characterId ? relation.toCharacter : relation.fromCharacter, characters);
  }

  const searchInput = liveRelationships.length > PAGE_SIZE || query ? <TextInput
    accessibilityLabel="搜索关系"
    value={query}
    onChangeText={(value) => { setQuery(value); setPage(0); setExpandedId(null); }}
    placeholder="搜索人物、关系"
    placeholderTextColor={palette.muted}
    style={[styles.search, !compact && styles.searchDesktop, { color: palette.text, borderColor: palette.border, backgroundColor: palette.surface }]}
  /> : null;

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: palette.text }]}>{liveRelationships.length} 条关系</Text>
        <View style={styles.headerActions}>
          {!compact ? searchInput : null}
          {writable ? <Pressable accessibilityRole="button" accessibilityLabel="新增关系" onPress={addRelation} style={({ pressed }) => [styles.addButton, { borderColor: palette.accent }, pressed && styles.pressed]}><Text style={{ color: palette.accent }}>新增关系</Text></Pressable> : null}
        </View>
      </View>
      {compact ? searchInput : null}
      <View style={[styles.list, { borderTopColor: palette.border }]}>
        {visibleRelationships.map((relation) => {
          const expanded = relation.id === expandedId;
          const summaryDescription = relation.id.startsWith('card:')
            ? relation.description.replace(/^初始关系(?:；\s*|$)/, '').trim()
            : relation.description;
          const counterpart = relation.fromCharacter === characterId ? relation.toCharacter : relation.fromCharacter;
          const inputName = characters.find((character) => character.id === counterpart)?.name ?? counterpart;
          const known = characters.some((character) => [character.id, character.name, ...(character.aliases ?? [])].some(value => normalize(value) === normalize(counterpart)));
          return <View key={relation.id} style={[styles.item, { borderBottomColor: palette.border }]}>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpandedId(expanded ? null : relation.id)} style={({ pressed }) => [styles.summary, compact && styles.summaryCompact, pressed && styles.pressed]}>
              <View style={[styles.summaryCopy, compact && styles.summaryCopyCompact]}>
                <View style={[styles.identity, compact && styles.identityCompact]}><Text style={[styles.name, { color: palette.text }]} numberOfLines={1}>{otherCharacter(relation) || '未指定人物'}</Text><Text style={[styles.relationBadge, { color: palette.accent, borderColor: palette.border }]} numberOfLines={1}>{relation.relation || '未标注'}</Text></View>
                {summaryDescription ? <Text style={[styles.description, { color: palette.muted }]} numberOfLines={1}>{summaryDescription}</Text> : null}
              </View>
              {expanded && writable && !known && inputName.trim() && onCreateCharacter ? <Pressable accessibilityRole="button" onPress={() => onCreateCharacter(inputName.trim())} style={styles.actionButton}><Text style={{ color: palette.accent }}>＋ 建档</Text></Pressable> : null}
              <Text style={[styles.disclosure, { color: palette.accent }]}>{expanded ? '−' : '＋'}</Text>
            </Pressable>
            {expanded && writable ? <View style={styles.editor}>
              <View style={[styles.editorRow, compact && styles.editorRowCompact]}>
                <View style={styles.editorField}><Text style={[styles.label, { color: palette.muted }]}>人物</Text><TextInput accessibilityLabel="关系人物" value={inputName} onChangeText={(value) => updateRelation(relation.id, { [relation.fromCharacter === characterId ? 'toCharacter' : 'fromCharacter']: value })} placeholder="姓名或别名" placeholderTextColor={palette.muted} style={[styles.input, { color: palette.text, borderColor: palette.border, backgroundColor: palette.surface }]} /></View>
                <View style={styles.editorField}><Text style={[styles.label, { color: palette.muted }]}>关系</Text><TextInput accessibilityLabel="关系标签" value={relation.relation} onChangeText={(value) => updateRelation(relation.id, { relation: value })} placeholder="关系" placeholderTextColor={palette.muted} style={[styles.input, { color: palette.text, borderColor: palette.border, backgroundColor: palette.surface }]} /></View>
              </View>
              <View style={styles.editorField}><Text style={[styles.label, { color: palette.muted }]}>备注</Text><TextInput accessibilityLabel="关系备注" value={relation.description} onChangeText={(value) => updateRelation(relation.id, { description: value })} multiline placeholder="备注" placeholderTextColor={palette.muted} style={[styles.input, styles.note, { color: palette.text, borderColor: palette.border, backgroundColor: palette.surface }]} /></View>
              <View style={styles.editorActions}><Pressable accessibilityRole="button" accessibilityLabel="移除关系" onPress={() => removeRelation(relation.id)} style={styles.actionButton}><Text style={{ color: palette.muted }}>移除关系</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel="收起关系编辑" onPress={() => setExpandedId(null)} style={[styles.actionButton, { borderColor: palette.accent }]}><Text style={{ color: palette.accent }}>收起</Text></Pressable></View>
            </View> : expanded ? <Text style={[styles.readOnlyDescription, { color: palette.muted }]}>{relation.description}</Text> : null}
          </View>;
        })}
      </View>
      {!visibleRelationships.length ? <Text style={[styles.empty, { color: palette.muted }]}>{query ? '没有匹配关系' : '暂无关系'}</Text> : null}
      {pageCount > 1 ? <View style={styles.pagination}><Pressable accessibilityRole="button" accessibilityLabel="上一页关系" disabled={currentPage === 0} onPress={() => { setExpandedId(null); setPage(Math.max(0, currentPage - 1)); }} style={styles.pageButton}><Text style={{ color: currentPage === 0 ? palette.muted : palette.accent }}>上一页</Text></Pressable><Text style={{ color: palette.muted }}>{currentPage + 1} / {pageCount}</Text><Pressable accessibilityRole="button" accessibilityLabel="下一页关系" disabled={currentPage >= pageCount - 1} onPress={() => { setExpandedId(null); setPage(Math.min(pageCount - 1, currentPage + 1)); }} style={styles.pageButton}><Text style={{ color: currentPage >= pageCount - 1 ? palette.muted : palette.accent }}>下一页</Text></Pressable></View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: 10 },
  header: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 16, fontWeight: '800' },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 12, marginLeft: 'auto' },
  addButton: { minHeight: 44, paddingHorizontal: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  search: { minHeight: 44, borderWidth: 1, paddingHorizontal: 12, fontSize: 13 },
  searchDesktop: { width: 260 },
  list: { borderTopWidth: StyleSheet.hairlineWidth },
  item: { borderBottomWidth: StyleSheet.hairlineWidth },
  summary: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 10 },
  summaryCompact: { paddingVertical: 8, gap: 4 },
  summaryCopy: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 20 },
  summaryCopyCompact: { flexDirection: 'column', alignItems: 'stretch', gap: 6 },
  identity: { width: 220, flexDirection: 'row', alignItems: 'center', gap: 8 },
  identityCompact: { width: '100%' },
  name: { fontSize: 15, fontWeight: '700', flexShrink: 1, maxWidth: 220 },
  relationBadge: { maxWidth: 130, borderWidth: 1, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2, fontSize: 12, flexShrink: 1 },
  description: { flexShrink: 1, minWidth: 0, fontSize: 13, lineHeight: 20 },
  disclosure: { width: 28, textAlign: 'right', fontSize: 18 },
  editor: { gap: 10, paddingBottom: 12, maxWidth: 960 },
  editorRow: { flexDirection: 'row', gap: 10 },
  editorRowCompact: { flexDirection: 'column' },
  editorField: { flex: 1, gap: 4 },
  label: { fontSize: 12 },
  input: { minHeight: 44, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13 },
  note: { minHeight: 72, maxHeight: 144, textAlignVertical: 'top' },
  readOnlyDescription: { paddingBottom: 12, fontSize: 13, lineHeight: 20 },
  editorActions: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  actionButton: { minHeight: 44, minWidth: 80, borderWidth: 1, borderColor: 'transparent', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  pagination: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 18 },
  pageButton: { minHeight: 44, minWidth: 64, alignItems: 'center', justifyContent: 'center' },
  empty: { minHeight: 48, textAlign: 'center', paddingVertical: 14 },
  pressed: { opacity: 0.72 },
});
