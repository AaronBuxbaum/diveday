"use client";

import { useState } from "react";
import {
  RepeatingItemCard,
  repeatingItemAddClass,
  repeatingItemRemoveClass,
} from "@/components/editor/RepeatingItemCard";
import { controlClass, Field, FieldGrid } from "@/components/ui/form";
import { TapButton } from "@/components/ui/TapButton";
import { useDraftRows } from "@/components/use-draft-rows";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { LEARNING_MATERIAL_LIMITS, MAX_LEARNING_MATERIALS } from "@/lib/training/course-limits";
import { draftFieldValue } from "./course-draft";
import { isMaterial } from "./draft-guards";

/** One row as the boxes hold it: every value a string, blank meaning absent. */
type Material = { name: string; url: string; note: string };
type Row = Material & { key: number };

type StoredMaterial = { name: string; url?: string; note?: string };

const fromStored = (material: StoredMaterial): Material => ({
  name: material.name,
  url: material.url ?? "",
  note: material.note ?? "",
});

const postedMaterials = (materials: readonly StoredMaterial[]) =>
  JSON.stringify(materials.map(fromStored));

/**
 * **What a student works through before the first day**, one card per item: its name, an optional
 * link and an optional one-line note (ADR 20261008-course-learning-materials).
 */
export function LearningMaterialsEditor({
  initialMaterials,
  storageKey,
}: {
  initialMaterials: StoredMaterial[];
  /** The unsaved-work draft these rows are part of; see `draftFieldValue`. */
  storageKey: string;
}) {
  const t = useStaffTranslations();
  const [nextKey, setNextKey] = useState(initialMaterials.length);
  const [rows, setRows] = useState<Row[]>(() =>
    initialMaterials.map((material, index) => ({ ...fromStored(material), key: index })),
  );
  const atMax = rows.length >= MAX_LEARNING_MATERIALS;

  const hidden = useDraftRows({
    storageKey,
    stored: initialMaterials,
    readDraft: (key) => draftFieldValue(key, "learningMaterialsJson"),
    isRow: isMaterial,
    toJson: postedMaterials,
    onRestore: (saved) => {
      setRows(saved.map((material, index) => ({ ...fromStored(material), key: index })));
      setNextKey(saved.length);
    },
  });

  function update(key: number, patch: Partial<Material>) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  return (
    <div className="flex flex-col gap-4">
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{t("courses.materials.empty")}</p>
      ) : null}
      {rows.map((row, index) => (
        <RepeatingItemCard
          key={row.key}
          remove={
            <TapButton
              onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}
              className={repeatingItemRemoveClass}
            >
              {t("courses.materials.remove", { number: index + 1 })}
            </TapButton>
          }
        >
          <FieldGrid columns={1}>
            <Field label={t("courses.materials.nameLabel", { number: index + 1 })}>
              <input
                required={Boolean(row.url.trim() || row.note.trim())}
                type="text"
                maxLength={LEARNING_MATERIAL_LIMITS.name}
                value={row.name}
                placeholder={t("courses.materials.namePlaceholder")}
                onChange={(event) => update(row.key, { name: event.target.value })}
                className={controlClass}
              />
            </Field>
            <Field
              label={t("courses.materials.linkLabel")}
              hint={t("courses.edit.optionalHint")}
              description={t("courses.materials.linkHint")}
            >
              <input
                type="url"
                inputMode="url"
                maxLength={LEARNING_MATERIAL_LIMITS.url}
                value={row.url}
                onChange={(event) => update(row.key, { url: event.target.value })}
                className={controlClass}
              />
            </Field>
            <Field label={t("courses.materials.noteLabel")} hint={t("courses.edit.optionalHint")}>
              <input
                type="text"
                maxLength={LEARNING_MATERIAL_LIMITS.note}
                value={row.note}
                placeholder={t("courses.materials.notePlaceholder")}
                onChange={(event) => update(row.key, { note: event.target.value })}
                className={controlClass}
              />
            </Field>
          </FieldGrid>
        </RepeatingItemCard>
      ))}
      {atMax ? (
        <p className="text-sm text-muted">
          {t("courses.materials.max", { max: MAX_LEARNING_MATERIALS })}
        </p>
      ) : (
        <div>
          <TapButton
            onClick={() => {
              setRows((current) => [...current, { name: "", url: "", note: "", key: nextKey }]);
              setNextKey((key) => key + 1);
            }}
            className={repeatingItemAddClass}
          >
            {t("courses.materials.add")}
          </TapButton>
        </div>
      )}
      <input
        ref={hidden}
        type="hidden"
        name="learningMaterialsJson"
        value={postedMaterials(rows)}
      />
    </div>
  );
}
