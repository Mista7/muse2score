import os
import re
import cv2
import numpy as np
import pytesseract
import img2pdf
from pdf2image import convert_from_path

# Target output directory for final musician PDFs
OUTPUT_DIR = "instruments"

def sanitize_name(text):
    text = re.sub(r'[^a-zA-Z0-9\s_-]', '', text).strip()
    text = re.sub(r'[\s]+', '_', text)
    return text

def detect_instrument_label(page_img, top_y, bottom_y):
    """
    Reads the full left margin on Page 1 to capture complete names
    like 'Alto Saxophone' or 'Flute 1' without clipping.
    """
    h, w, _ = page_img.shape
    # Expand margin scan window to capture longer names like "Alto Saxophone"
    label_crop = page_img[top_y:bottom_y, 0:int(w * 0.22)]
    
    gray = cv2.cvtColor(label_crop, cv2.COLOR_BGR2GRAY)
    gray = cv2.resize(gray, (0, 0), fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
    
    text = pytesseract.image_to_string(gray, config='--psm 6').strip()
    clean = sanitize_name(text)
    
    # Prettify common OCR misreads
    if "Sax" in clean:
        return "Alto_Saxophone"
    return clean if len(clean) > 1 else ""

def get_clean_system_slices(binary_img, img_w, img_h):
    """
    Finds horizontal staff lines and returns non-overlapping vertical slices.
    """
    h_kernel_len = int(img_w * 0.3)
    h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (h_kernel_len, 1))
    horizontal_lines = cv2.morphologyEx(binary_img, cv2.MORPH_OPEN, h_kernel)

    contours, _ = cv2.findContours(horizontal_lines, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    y_positions = sorted([cv2.boundingRect(c)[1] for c in contours if cv2.boundingRect(c)[2] > h_kernel_len])

    if not y_positions:
        return []

    # Group lines into staff systems
    raw_staves = []
    current_group = []

    for y in y_positions:
        if not current_group:
            current_group.append(y)
        else:
            if y - current_group[-1] < 45:
                current_group.append(y)
            else:
                raw_staves.append((min(current_group), max(current_group)))
                current_group = [y]
    if current_group:
        raw_staves.append((min(current_group), max(current_group)))

    # Merge Piano / Grand Staves
    merged_systems = []
    for top_y, bottom_y in raw_staves:
        if not merged_systems:
            merged_systems.append([top_y, bottom_y])
        else:
            prev_bottom = merged_systems[-1][1]
            if top_y - prev_bottom < 90:
                merged_systems[-1][1] = bottom_y
            else:
                merged_systems.append([top_y, bottom_y])

    # Clean bounds
    system_bounds = []
    num_systems = len(merged_systems)

    for i, (sys_top, sys_bottom) in enumerate(merged_systems):
        if i == 0:
            top_bound = max(0, sys_top - 40)
        else:
            prev_bottom = merged_systems[i-1][1]
            top_bound = (prev_bottom + sys_top) // 2

        if i == num_systems - 1:
            bottom_bound = min(img_h, sys_bottom + 50)
        else:
            next_top = merged_systems[i+1][0]
            bottom_bound = (sys_bottom + next_top) // 2

        system_bounds.append((top_bound, bottom_bound))

    return system_bounds

def add_header_to_first_page(img, title_text):
    """
    Adds a clean, professional instrument title banner at the top of Page 1.
    """
    h, w, c = img.shape
    header_h = 140
    header_canvas = np.ones((header_h, w, c), dtype=np.uint8) * 255
    
    display_title = title_text.replace("_", " ")
    font = cv2.FONT_HERSHEY_SIMPLEX
    font_scale = 1.4
    thickness = 3
    
    text_size, _ = cv2.getTextSize(display_title, font, font_scale, thickness)
    text_x = (w - text_size[0]) // 2
    text_y = 90

    cv2.putText(header_canvas, display_title, (text_x, text_y), font, font_scale, (0, 0, 0), thickness, cv2.LINE_AA)
    
    return np.vstack([header_canvas, img])

def paginate_and_export_pdf(inst_name, images, output_dir, whitespace_gap=50, page_margin=90):
    """
    Paginates slices into standard printable pages with padding.
    """
    if not images:
        return

    max_w = max(img.shape[1] for img in images)
    standardized_images = []
    
    for img in images:
        h, w, _ = img.shape
        if w < max_w:
            pad_w = max_w - w
            white_pad = np.ones((h, pad_w, 3), dtype=np.uint8) * 255
            img = np.hstack([img, white_pad])
        standardized_images.append(img)

    target_page_height = int(max_w * 1.3)
    spacer = np.ones((whitespace_gap, max_w, 3), dtype=np.uint8) * 255
    top_bottom_padding = np.ones((page_margin, max_w, 3), dtype=np.uint8) * 255
    max_content_height = target_page_height - (page_margin * 2)

    current_page_elements = []
    current_page_height = 0
    temp_page_paths = []

    def build_full_page_canvas(elements, page_num):
        page_content = []
        for idx, slice_img in enumerate(elements):
            page_content.append(slice_img)
            if idx < len(elements) - 1:
                page_content.append(spacer)

        page_body = np.vstack(page_content)
        
        # Add title header to Page 1
        if page_num == 1:
            page_body = add_header_to_first_page(page_body, inst_name)

        unpadded_page = np.vstack([top_bottom_padding, page_body, top_bottom_padding])
        current_h = unpadded_page.shape[0]

        # Fill remaining page height with clean white space
        if current_h < target_page_height:
            fill_amount = target_page_height - current_h
            white_fill = np.ones((fill_amount, max_w, 3), dtype=np.uint8) * 255
            full_canvas = np.vstack([unpadded_page, white_fill])
        else:
            full_canvas = unpadded_page

        temp_img_path = os.path.join(output_dir, f"_temp_{inst_name}_pg_{page_num}.png")
        cv2.imwrite(temp_img_path, full_canvas)
        return temp_img_path

    for img in standardized_images:
        img_h = img.shape[0]
        additional_height = img_h if not current_page_elements else (img_h + whitespace_gap)

        if current_page_elements and (current_page_height + additional_height > max_content_height):
            temp_path = build_full_page_canvas(current_page_elements, len(temp_page_paths) + 1)
            temp_page_paths.append(temp_path)
            current_page_elements = [img]
            current_page_height = img_h
        else:
            current_page_elements.append(img)
            current_page_height += additional_height

    if current_page_elements:
        temp_path = build_full_page_canvas(current_page_elements, len(temp_page_paths) + 1)
        temp_page_paths.append(temp_path)

    pdf_output_path = os.path.join(output_dir, f"{inst_name}_Part.pdf")
    
    with open(pdf_output_path, "wb") as f:
        f.write(img2pdf.convert(temp_page_paths))

    print(f"   --> Exported PDF ({len(temp_page_paths)} page(s)): {pdf_output_path}")

    for temp_p in temp_page_paths:
        if os.path.exists(temp_p):
            os.remove(temp_p)

def process_score_to_instruments(pdf_path="test.pdf", output_dir="instruments"):
    os.makedirs(output_dir, exist_ok=True)

    print(f"[*] Loading PDF score: '{pdf_path}'...")
    pages = convert_from_path(pdf_path, dpi=200)
    print(f"[*] Processing {len(pages)} pages...")

    master_instrument_names = []
    instrument_files = {}

    for page_idx, page in enumerate(pages):
        page_num = page_idx + 1
        og_img = cv2.cvtColor(np.array(page), cv2.COLOR_RGB2BGR)
        img_h, img_w, _ = og_img.shape
        gray = cv2.cvtColor(og_img, cv2.COLOR_BGR2GRAY)

        _, binary = cv2.threshold(gray, 200, 255, cv2.THRESH_BINARY_INV)

        bounds = get_clean_system_slices(binary, img_w, img_h)

        if not bounds:
            print(f"[-] Page {page_num:02d}: No staves detected (Skipping Title/Text Page)")
            continue

        print(f"[+] Page {page_num:02d}: Detected {len(bounds)} instrument systems.")

        # Lock Master Names from the first music page
        if not master_instrument_names:
            print("    [*] Locking Master Instrument Names from Page 1...")
            for idx, (top_y, bottom_y) in enumerate(bounds):
                ocr_label = detect_instrument_label(og_img, top_y, bottom_y)
                if ocr_label:
                    inst_name = f"{idx+1:02d}_{ocr_label}"
                else:
                    inst_name = f"Instrument_{idx+1:02d}"
                master_instrument_names.append(inst_name)
                instrument_files[inst_name] = []

        # Start slicing after the left label margin (~12% width) to keep staff lines clean
        music_start_x = int(img_w * 0.12)

        for idx, (top_y, bottom_y) in enumerate(bounds):
            if idx >= len(master_instrument_names):
                break

            inst_name = master_instrument_names[idx]
            crop = og_img[top_y:bottom_y, music_start_x:img_w]

            temp_crop_folder = os.path.join(output_dir, "_temp_crops")
            os.makedirs(temp_crop_folder, exist_ok=True)

            file_path = os.path.join(temp_crop_folder, f"{inst_name}_pg{page_num:02d}.png")
            cv2.imwrite(file_path, crop)
            instrument_files[inst_name].append(file_path)

    print("\n[*] Compiling final instrument PDFs into ./instruments/...")
    for inst_name, image_paths in instrument_files.items():
        if not image_paths:
            continue
        images = [cv2.imread(p) for p in sorted(image_paths)]
        paginate_and_export_pdf(inst_name, images, output_dir)

    # Clean up temporary crop directory
    temp_crop_folder = os.path.join(output_dir, "_temp_crops")
    if os.path.exists(temp_crop_folder):
        import shutil
        shutil.rmtree(temp_crop_folder)

    print("\n[*] All musician parts generated cleanly inside ./instruments/!")

if __name__ == "__main__":
    process_score_to_instruments("test.pdf", "instruments")
