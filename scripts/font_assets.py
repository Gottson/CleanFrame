"""Build the exact private-font overlay used by preview and local packaging.

Pangram binaries remain in ignored .local/ storage. A public checkout ships
Manrope, Allo, Geist and Newsreader. Complete local Pangram pairs are added directly
to the widget ZIP; they are never copied into app/.
"""
from pathlib import Path
import json
import re
from urllib.parse import urlsplit
import zipfile
from local_config import override_identity
from private_files import check_widget, generated_path, private_path, secret_content

ROOT = Path(__file__).resolve().parents[1]
PUBLIC_FONT_IDS = ['geist', 'newsreader', 'allo', 'allofriendly']
PRIVATE_FONTS = [
    {
        'id': 'montreal', 'family': 'Study Montreal', 'folder': 'neue-montreal',
        'files': [('PPNeueMontreal-Light.ttf', 300), ('PPNeueMontreal-Regular.ttf', 400)],
        'metrics': 'size-adjust:100.699301%;ascent-override:105.859722%;descent-override:29.791667%;line-gap-override:0%',
    },
    {
        'id': 'mori', 'family': 'Study Mori', 'folder': 'mori',
        'files': [('PPMori-Extralight.ttf', 200), ('PPMori-Regular.ttf', 400)],
        'metrics': 'size-adjust:102.857143%;ascent-override:103.638889%;descent-override:29.166667%;line-gap-override:0%',
    },
    {
        'id': 'pangram', 'family': 'Study Pangram', 'folder': 'pangram-sans',
        'files': [('PPPangramSans-Light.ttf', 300), ('PPPangramSans-Regular.ttf', 400)],
        'metrics': 'size-adjust:101.408451%;ascent-override:105.119444%;descent-override:29.583333%;line-gap-override:0%',
    },
]


def is_runtime_source(name):
    """Keep retained rendering tools and legacy layout assets out of the widget."""
    if name in ['grid.css', 'optics.js']:
        return False
    if name.startswith(('assets/grid/', 'assets/vendor/')):
        return False
    return not re.fullmatch(r'assets/wallpapers/[^/]+-glass-\d+\.png', name)


def local_wallpaper_overlay(root=ROOT):
    """Läs git-ignorerade privata foton från .local/wallpapers/ och slå ihop med katalogen."""
    local_dir = (root / '.local/wallpapers').resolve()
    cat_file = local_dir / 'catalog.json'
    if not cat_file.is_file() or cat_file.is_symlink():
        return {}
    try:
        data = json.loads(cat_file.read_text())
    except Exception as err:
        raise ValueError('Invalid JSON in .local/wallpapers/catalog.json') from err
    if not isinstance(data, dict) or not isinstance(data.get('wallpapers'), list):
        raise ValueError('.local/wallpapers/catalog.json must contain a wallpapers list')

    assets = {}
    local_entries = []
    for entry in data['wallpapers']:
        if not isinstance(entry, dict):
            continue
        wid = entry.get('id')
        if not isinstance(wid, str) or not re.fullmatch(r'[a-z0-9_-]{2,64}', wid):
            continue
        expected = [
            (f'assets/wallpapers/{wid}.jpg', local_dir / 'wallpapers' / f'{wid}.jpg'),
            (f'assets/wallpapers/{wid}-thumb.jpg', local_dir / 'wallpapers' / f'{wid}-thumb.jpg'),
            (f'assets/wallpapers/{wid}-panel.jpg', local_dir / 'wallpapers' / f'{wid}-panel.jpg'),
            (f'assets/materials/{wid}-study-soft.jpg', local_dir / 'materials' / f'{wid}-study-soft.jpg'),
            (f'assets/materials/{wid}-field-blur.jpg', local_dir / 'materials' / f'{wid}-field-blur.jpg'),
            (f'assets/materials/{wid}-field-frost.jpg', local_dir / 'materials' / f'{wid}-field-frost.jpg'),
            (f'assets/materials/{wid}-field-clear.jpg', local_dir / 'materials' / f'{wid}-field-clear.jpg'),
        ]
        resolved = [(pkg_name, path.resolve()) for pkg_name, path in expected]
        if not all(path.is_relative_to(local_dir) and path.is_file() and not path.is_symlink() for _, path in resolved):
            continue
        for pkg_name, path in resolved:
            assets[pkg_name] = path
        item = dict(entry)
        item['local'] = True
        local_entries.append(item)

    if not local_entries:
        return {}

    if data.get('onlyLocal'):
        merged = local_entries
    else:
        base_path = root / 'app/assets/wallpapers/catalog.js'
        base_walls = []
        if base_path.is_file():
            m = re.search(r'window\.CleanFrameWallpapers\s*=\s*(\[.*\]);', base_path.read_text(), re.S)
            if m:
                base_walls = json.loads(m.group(1))
        local_ids = {w['id'] for w in local_entries}
        merged = local_entries + [w for w in base_walls if w.get('id') not in local_ids]

    assets['assets/wallpapers/catalog.js'] = (
        '/* Bundled gallery + local photo overlay. */\n'
        'window.CleanFrameWallpapers = ' + json.dumps(merged, indent=2, ensure_ascii=False) + ';\n'
    ).encode()
    return assets


def is_local_only_wallpapers(root=ROOT):
    """Returnera True om .local/wallpapers/catalog.json aktiverar onlyLocal med giltiga foton."""
    cat_file = (root / '.local/wallpapers').resolve() / 'catalog.json'
    if not cat_file.is_file() or cat_file.is_symlink():
        return False
    try:
        data = json.loads(cat_file.read_text())
    except Exception:
        return False
    return isinstance(data, dict) and bool(data.get('onlyLocal'))


def _validate_http_url(url):
    parsed = urlsplit(url)
    return parsed.scheme in ('http', 'https') and bool(parsed.netloc)


def font_overlay(root=ROOT, include_private=True):
    """Return package-relative paths mapped to bytes or allowlisted font files."""
    sources = (root / '.local/research/font-candidates').resolve()
    assets = {}
    private_ids = []
    css = ['/* Local font overlay. Proprietary binaries are not part of app/. */']
    if include_private:
        for font in PRIVATE_FONTS:
            files = [(sources / font['folder'] / name).resolve() for name, _ in font['files']]
            # Exclude incomplete pairs and symlinks that leave the private font folder.
            if not all(path.is_relative_to(sources) and path.is_file() for path in files):
                continue
            private_ids.append(font['id'])
            for (name, weight), source in zip(font['files'], files):
                relative = font['folder'] + '/' + name
                assets['assets/private-fonts/' + relative] = source
                css.append("@font-face{font-family:'" + font['family'] + "';font-style:normal;"
                           'font-weight:' + str(weight) + ";src:url('private-fonts/" + relative + "') format('truetype');"
                           'font-display:block;' + font['metrics'] + '}')
        assets.update(local_wallpaper_overlay(root))
    assets['assets/private-fonts.css'] = ('\n'.join(css) + '\n').encode()
    assets['assets/font-catalog.js'] = ('window.CleanFramePrivateFontIDs = '
                                       + json.dumps(private_ids + PUBLIC_FONT_IDS) + ';\n').encode()
    ha_cfg = root / '.local/ha.json'
    if include_private and ha_cfg.is_file() and not ha_cfg.is_symlink():
        try:
            raw_ha = json.loads(ha_cfg.read_text())
        except Exception as err:
            raise ValueError('Invalid JSON in .local/ha.json') from err
        if not isinstance(raw_ha, dict):
            raise ValueError('.local/ha.json must contain a JSON object')
        # Baka aldrig in HA-token i TV-paketet (.wgt); tillåt bara token-fri http(s) jsonUrl + intervall/maxAge.
        safe_ha = {}
        if 'jsonUrl' in raw_ha and raw_ha['jsonUrl'] is not None:
            url = raw_ha['jsonUrl'].strip() if isinstance(raw_ha['jsonUrl'], str) else ''
            if url:
                if not _validate_http_url(url):
                    raise ValueError('jsonUrl in .local/ha.json must be an http:// or https:// URL')
                safe_ha['jsonUrl'] = url
        if isinstance(raw_ha.get('intervalMs'), (int, float)) and raw_ha['intervalMs'] >= 15000:
            safe_ha['intervalMs'] = int(raw_ha['intervalMs'])
        if isinstance(raw_ha.get('maxAgeMs'), (int, float)) and raw_ha['maxAgeMs'] >= 60000:
            safe_ha['maxAgeMs'] = int(raw_ha['maxAgeMs'])
        payload = json.dumps(safe_ha) if safe_ha else 'null'
        assets['assets/ha-config.js'] = ('window.CleanFrameHAConfig = ' + payload + ';\n').encode()
    else:
        assets['assets/ha-config.js'] = b'window.CleanFrameHAConfig = null;\n'
    return assets


def write_widget_archive(output, root=ROOT, include_private=True, identity=None):
    """Create an unsigned archive without reading signing or device settings."""
    app = root / 'app'
    overlay = font_overlay(root, include_private)
    skip_stock_walls = (
        include_private
        and 'assets/wallpapers/catalog.js' in overlay
        and is_local_only_wallpapers(root)
    )
    if identity is not None:
        overlay['config.xml'] = override_identity((app / 'config.xml').read_bytes(), identity)
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED, allowZip64=False) as package:
        for source in sorted(app.rglob('*')):
            name = source.relative_to(app).as_posix()
            # SDK build output is never an input, even for a personal build.
            # Skip it before inspecting copied keys, fonts or symlinks.
            if generated_path(name):
                continue
            if source.is_symlink():
                raise ValueError('Widget assets must be regular files, not symlinks: ' + name)
            if not source.is_file():
                continue
            if private_path(name) or secret_content(source.read_bytes()):
                raise ValueError('Private material in app source: ' + name)
            if name.startswith('assets/private-fonts/'):
                raise ValueError('Private font binaries must stay in .local/, not app/.')
            if skip_stock_walls and name.endswith('.jpg') and name.startswith(('assets/wallpapers/', 'assets/materials/')):
                continue
            if name not in overlay and is_runtime_source(name):
                package.write(source, name)
        for name, source in sorted(overlay.items()):
            if isinstance(source, Path):
                package.write(source, name)
            else:
                package.writestr(name, source)
    check_widget(output)

