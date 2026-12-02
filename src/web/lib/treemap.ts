export interface TreemapInput<T> {
  id: string;
  weight: number;
  data: T;
}

export interface TreemapRect<T> {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  data: T;
}

interface WeightedItem<T> {
  id: string;
  area: number;
  data: T;
}

function worstAspectRatio(row: WeightedItem<unknown>[], sideLength: number): number {
  if (row.length === 0 || sideLength <= 0) return Infinity;
  let sum = 0;
  let minA = Infinity;
  let maxA = 0;
  for (const item of row) {
    sum += item.area;
    if (item.area < minA) minA = item.area;
    if (item.area > maxA) maxA = item.area;
  }
  if (minA <= 0) return Infinity;
  const s2 = sum * sum;
  const l2 = sideLength * sideLength;
  return Math.max((l2 * maxA) / s2, s2 / (l2 * minA));
}

export function computeTreemap<T>(
  items: TreemapInput<T>[],
  width: number,
  height: number,
): TreemapRect<T>[] {
  if (items.length === 0 || width <= 0 || height <= 0) {
    return [];
  }

  const positive = items.map((item) => ({
    ...item,
    weight: item.weight > 0 ? item.weight : 1,
  }));
  positive.sort((a, b) => b.weight - a.weight);

  const totalWeight = positive.reduce((s, i) => s + i.weight, 0);
  const totalArea = width * height;

  const remaining: WeightedItem<T>[] = positive.map((item) => ({
    id: item.id,
    area: (item.weight / totalWeight) * totalArea,
    data: item.data,
  }));

  const rects: TreemapRect<T>[] = [];
  let rx = 0;
  let ry = 0;
  let rw = width;
  let rh = height;
  let currentRow: WeightedItem<T>[] = [];

  const layoutRow = (row: WeightedItem<T>[]) => {
    if (row.length === 0) return;
    const rowArea = row.reduce((s, r) => s + r.area, 0);
    if (rw >= rh) {
      const colW = rh > 0 ? rowArea / rh : 0;
      let cy = ry;
      for (const item of row) {
        const itemH = colW > 0 ? item.area / colW : 0;
        rects.push({ id: item.id, x: rx, y: cy, w: colW, h: itemH, data: item.data });
        cy += itemH;
      }
      rx += colW;
      rw = Math.max(0, rw - colW);
    } else {
      const rowH = rw > 0 ? rowArea / rw : 0;
      let cx = rx;
      for (const item of row) {
        const itemW = rowH > 0 ? item.area / rowH : 0;
        rects.push({ id: item.id, x: cx, y: ry, w: itemW, h: rowH, data: item.data });
        cx += itemW;
      }
      ry += rowH;
      rh = Math.max(0, rh - rowH);
    }
  };

  for (const item of remaining) {
    const shortSide = Math.min(rw, rh);
    if (currentRow.length === 0) {
      currentRow.push(item);
      continue;
    }
    const curWorst = worstAspectRatio(currentRow, shortSide);
    const nextWorst = worstAspectRatio([...currentRow, item], shortSide);
    if (nextWorst <= curWorst) {
      currentRow.push(item);
    } else {
      layoutRow(currentRow);
      currentRow = [item];
    }
  }
  layoutRow(currentRow);

  return rects;
}
