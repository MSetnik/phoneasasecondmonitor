"""Stage phone display modes alongside the signed driver's original settings."""
from pathlib import Path
import shutil
import xml.etree.ElementTree as ET


def prepare_settings(directory: Path) -> None:
    settings = directory / 'vdd_settings.xml'
    shutil.copyfile(settings, directory / 'vdd_defaults.xml')
    tree = ET.parse(settings)
    modes = tree.find('resolutions')
    existing = [(int(m.findtext('width')), int(m.findtext('height'))) for m in modes]
    fold = [(1730,1440), (1728,1440), (1298,1080), (1296,1080), (1082,900), (1080,900)]
    shapes = fold + [(2560,1440), (2560,1152), (2560,1024), (1920,1080), (1600,900), (1280,1066), (960,800), (800,670),
              (1280,720), (960,540), (1920,864), (960,432), (1920,768), (960,384), (960,450)]

    def write_modes(filename, sizes):
        # Driver 25.7.23 appends each global rate to the per-mode rates and
        # advertises the first entry as preferred. Avoid duplicates and SVGA default.
        tree.find('global').clear()
        for rate in (90, 120):
            ET.SubElement(tree.find('global'), 'g_refresh_rate').text = str(rate)
        modes.clear()
        for width, height in dict.fromkeys(sizes):
            mode = ET.SubElement(modes, 'resolution')
            for tag, value in [('width',width), ('height',height), ('refresh_rate',60)]:
                ET.SubElement(mode, tag).text = str(value)
        tree.write(filename, encoding='utf-8', xml_declaration=True)

    both = [pair for w,h in shapes for pair in [(w,h),(h,w)]]
    write_modes(settings, [(1920,1080)] + both + existing)
    # Use a shorter mobile table if Windows cannot start the full mode table.
    compact = [(1920,1080), (2560,1440), (1600,900)] + fold + [(960,800), (960,432)]
    write_modes(directory/'vdd_phone_compact.xml', [pair for w,h in compact for pair in [(w,h),(h,w)]])
