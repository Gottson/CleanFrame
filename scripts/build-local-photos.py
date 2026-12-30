#!/usr/bin/env python3
"""Bygg privata TV-bakgrunder från .local/photos/ till .local/wallpapers/.

Användning (från CleanFrames rot):
    uv run --no-project --with pillow python3 scripts/build-local-photos.py

Foton i .local/photos/ och genererade filer i .local/wallpapers/ är git-ignorerade
och injiceras automatiskt vid lokal förhandsvisning och .wgt-paketering utan att
någonsin hamna i spårade app/-filer eller i det publika git-repot.
"""
import argparse
import json
import re
import shutil
import unicodedata
from pathlib import Path
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageOps, ImageStat

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_SRC = ROOT / '.local/photos'
OUT_DIR = ROOT / '.local/wallpapers'
IMAGE_EXTS = {'.jpg', '.jpeg', '.png', '.webp'}
MONTHS_SV = {
    1: 'jan', 2: 'feb', 3: 'mar', 4: 'apr', 5: 'maj', 6: 'jun',
    7: 'jul', 8: 'aug', 9: 'sep', 10: 'okt', 11: 'nov', 12: 'dec',
}


def region_luma(img, box):
    crop = img.crop(box).convert('L')
    return ImageStat.Stat(crop).mean[0] / 255.0


def save_jpg(img, path, quality=88, subsampling=2):
    img.save(path, 'JPEG', quality=quality, subsampling=subsampling, optimize=True, progressive=False)


def slugify(text):
    norm = unicodedata.normalize('NFKD', text).encode('ascii', 'ignore').decode('ascii')
    slug = re.sub(r'[^a-z0-9]+', '-', norm.lower()).strip('-')
    return (slug[:36] or 'foto').strip('-')


def pretty_name(stem):
    """Skapa ett snyggt svenskt visningsnamn från kamerafilnamn eller eget filnamn."""
    m = re.search(r'(20\d{2})(\d{2})(\d{2})', stem)
    if m:
        year, month, day = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if 1 <= month <= 12 and 1 <= day <= 31:
            return f'{day} {MONTHS_SV[month]} {year}'
    cleaned = re.sub(r'[_-]+', ' ', stem).strip()
    return cleaned[:40] if cleaned else 'Eget foto'


def render_16x9(base):
    """Anpassa foto till 1920x1080 med lätt skärpning för Tizens 1080p->4K-uppskalning."""
    w, h = base.size
    sharpen = ImageFilter.UnsharpMask(radius=0.8, percent=35, threshold=3)
    if w >= h:
        out = ImageOps.fit(base, (1920, 1080), Image.Resampling.LANCZOS, centering=(0.5, 0.5))
        return out.filter(sharpen) if w > 1920 else out

    # Porträttfoto: mjukt oskärpt, lätt dämpad bakgrund + centrerat skarpt foto med subtil skugga.
    backdrop = ImageOps.fit(base, (1920, 1080), Image.Resampling.LANCZOS, centering=(0.5, 0.5))
    backdrop = ImageEnhance.Brightness(backdrop.filter(ImageFilter.GaussianBlur(radius=48))).enhance(0.46)
    backdrop = ImageEnhance.Color(backdrop).enhance(0.88)

    fg_h = 980
    fg_w = max(1, round(w * (fg_h / h)))
    if fg_w > 1680:
        fg_w = 1680
        fg_h = max(1, round(h * (fg_w / w)))
    fg = base.resize((fg_w, fg_h), Image.Resampling.LANCZOS)
    if h > fg_h:
        fg = fg.filter(sharpen)

    x = (1920 - fg_w) // 2
    y = (1080 - fg_h) // 2

    canvas = backdrop.convert('RGBA')
    shadow = Image.new('RGBA', (1920, 1080), (0, 0, 0, 0))
    draw = ImageDraw.Draw(shadow)
    draw.rectangle((x - 4, y + 6, x + fg_w + 4, y + fg_h + 14), fill=(0, 0, 0, 145))
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=22))
    canvas = Image.alpha_composite(canvas, shadow)

    # Diskret ljus inre kantlinje som lyfter fram porträttet mot bakgrunden.
    border = Image.new('RGBA', (1920, 1080), (0, 0, 0, 0))
    bdraw = ImageDraw.Draw(border)
    bdraw.rectangle((x - 2, y - 2, x + fg_w + 1, y + fg_h + 1), outline=(255, 255, 255, 42), width=2)
    canvas = Image.alpha_composite(canvas, border)
    canvas.paste(fg.convert('RGBA'), (x, y))
    return canvas.convert('RGB')


def build_photo(src_path, wid, name, wp_dir, mat_dir):
    with Image.open(src_path) as orig:
        orig.load()
        base = ImageOps.exif_transpose(orig).convert('RGB')

    bg = render_16x9(base)
    thumb = bg.resize((512, 288), Image.Resampling.LANCZOS)

    # Förrenderade glas- och oskärpelager som matchar CleanFrames TV-rendering utan live-blur.
    # Oskärpta material kan beräknas i halv upplösning och skalas upp för snabbare bygge och mindre .wgt.
    half = bg.resize((960, 540), Image.Resampling.LANCZOS)
    panel = ImageEnhance.Brightness(half.filter(ImageFilter.GaussianBlur(radius=17))).enhance(0.68)
    study_soft = ImageEnhance.Brightness(half.filter(ImageFilter.GaussianBlur(radius=14))).enhance(0.82)
    field_blur = ImageEnhance.Brightness(half.filter(ImageFilter.GaussianBlur(radius=16))).enhance(0.84)
    field_frost = ImageEnhance.Brightness(
        ImageEnhance.Color(half.filter(ImageFilter.GaussianBlur(radius=21))).enhance(1.12)
    ).enhance(0.86)
    field_clear = ImageEnhance.Brightness(half.filter(ImageFilter.GaussianBlur(radius=7))).enhance(0.88)

    # 4:4:4 chroma och hög kvalitet på huvudbilden ger renare detaljer när TV:n skalar 1080p -> 4K.
    save_jpg(bg, wp_dir / f'{wid}.jpg', quality=92, subsampling=0)
    save_jpg(thumb, wp_dir / f'{wid}-thumb.jpg', quality=82, subsampling=2)
    save_jpg(panel.resize((1920, 1080), Image.Resampling.BILINEAR), wp_dir / f'{wid}-panel.jpg', quality=78, subsampling=2)
    save_jpg(study_soft.resize((1920, 1080), Image.Resampling.BILINEAR), mat_dir / f'{wid}-study-soft.jpg', quality=78, subsampling=2)
    save_jpg(field_blur.resize((1920, 1080), Image.Resampling.BILINEAR), mat_dir / f'{wid}-field-blur.jpg', quality=78, subsampling=2)
    save_jpg(field_frost.resize((1920, 1080), Image.Resampling.BILINEAR), mat_dir / f'{wid}-field-frost.jpg', quality=78, subsampling=2)
    save_jpg(field_clear.resize((1920, 1080), Image.Resampling.BILINEAR), mat_dir / f'{wid}-field-clear.jpg', quality=78, subsampling=2)

    overall = region_luma(bg, (0, 0, 1920, 1080))
    tr_luma = region_luma(bg, (1280, 0, 1920, 220))
    br_luma = region_luma(bg, (1280, 720, 1920, 1080))
    tl_luma = region_luma(bg, (80, 40, 620, 220))

    return {
        'id': wid,
        'name': name,
        'src': f'assets/wallpapers/{wid}.jpg',
        'thumb': f'assets/wallpapers/{wid}-thumb.jpg',
        'local': True,
        'tone': 'light' if overall > 0.52 else 'dark',
        'ut': {
            'tr': 'dark' if tr_luma > 0.72 else ('mist' if tr_luma > 0.45 else 'light'),
            'br': 'dark' if br_luma > 0.72 else ('mist' if br_luma > 0.45 else 'light'),
        },
        'frostVeil': 0.36 if overall > 0.58 else (0.20 if overall > 0.38 else 0.12),
        'listColumn': 2 if overall > 0.5 else 0,
        'dockQuiet': False,
        'clockMist': tl_luma > 0.45,
    }


def photo_sort_key(path):
    """Sortera foton kronologiskt (EXIF DateTimeOriginal eller filnamnsdatum), sedan filnamn."""
    try:
        with Image.open(path) as im:
            exif = im.getexif()
            exif_sub = exif.get_ifd(0x8769) if exif else {}
            dt = (exif_sub.get(36867) if exif_sub else None) or exif.get(36867)
            if isinstance(dt, str):
                m = re.match(r'(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2}):(\d{2})', dt)
                if m:
                    return (0, ''.join(m.groups()), path.name.lower())
    except Exception:
        pass
    m = re.search(r'(20\d{2})(\d{2})(\d{2})(?:[_-]?(\d{6}))?', path.stem)
    if m:
        return (0, m.group(1) + m.group(2) + m.group(3) + (m.group(4) or '000000'), path.name.lower())
    return (1, '', path.name.lower())


def main():
    parser = argparse.ArgumentParser(description='Bygg privata bakgrundsbilder från .local/photos/.')
    parser.add_argument('--source', type=Path, default=DEFAULT_SRC, help='Källmapp med foton (standard: .local/photos)')
    parser.add_argument('--output', type=Path, default=OUT_DIR, help='Utmapp (standard: .local/wallpapers)')
    parser.add_argument('--only-local', action='store_true', help='Visa endast lokala foton i galleriet')
    args = parser.parse_args()

    if not args.source.is_dir():
        raise SystemExit(f'Källmappen saknas: {args.source}')

    files = sorted(
        (
            p for p in args.source.iterdir()
            if p.is_file() and not p.name.startswith('.') and p.suffix.lower() in IMAGE_EXTS
        ),
        key=photo_sort_key,
    )
    if not files:
        raise SystemExit(f'Inga bilder hittades i {args.source}')

    wp_dir = args.output / 'wallpapers'
    mat_dir = args.output / 'materials'
    if args.output.exists():
        shutil.rmtree(args.output)
    wp_dir.mkdir(parents=True, exist_ok=True)
    mat_dir.mkdir(parents=True, exist_ok=True)

    used_ids = set()
    name_counts = {}
    raw_names = [pretty_name(p.stem) for p in files]
    name_totals = {}
    for n in raw_names:
        name_totals[n] = name_totals.get(n, 0) + 1

    entries = []
    for idx, (src_path, base_name) in enumerate(zip(files, raw_names), 1):
        wid = f'local-{idx:02d}-{slugify(src_path.stem)}'
        while wid in used_ids:
            wid += 'x'
        used_ids.add(wid)

        if name_totals[base_name] > 1:
            name_counts[base_name] = name_counts.get(base_name, 0) + 1
            display_name = f'{base_name} ({name_counts[base_name]})'
        else:
            display_name = base_name

        entry = build_photo(src_path, wid, display_name, wp_dir, mat_dir)
        entries.append(entry)
        print(f'[{idx:02d}/{len(files):02d}] {display_name} -> {wid} (tone={entry["tone"]})')

    catalog = {'onlyLocal': bool(args.only_local), 'wallpapers': entries}
    (args.output / 'catalog.json').write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + '\n')

    total_mb = sum(p.stat().st_size for p in args.output.rglob('*.jpg')) / (1024 * 1024)
    print(f'Klart! Byggde {len(entries)} privata bakgrunder i {args.output} ({total_mb:.1f} MB totalt).')


if __name__ == '__main__':
    main()
