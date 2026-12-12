"""Extract physical PDF pages with Docling table recognition and image OCR."""
import argparse
import json
import os
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source")
    parser.add_argument("destination")
    parser.add_argument("--ocr", choices=["true", "false"], default="true")
    parser.add_argument("--max-pages", type=int, default=300)
    args = parser.parse_args()

    import pypdfium2 as pdfium
    import numpy as np
    from rapidocr import RapidOCR
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import PdfPipelineOptions, RapidOcrOptions, TableFormerMode
    from docling.document_converter import DocumentConverter, PdfFormatOption

    pdf = pdfium.PdfDocument(args.source)
    page_count = len(pdf)
    pdf.close()
    if page_count < 1 or page_count > args.max_pages:
        raise ValueError("PDF page count is outside the configured extraction limit")

    options = PdfPipelineOptions()
    options.do_ocr = args.ocr == "true"
    options.ocr_options = RapidOcrOptions(force_full_page_ocr=False)
    options.do_table_structure = True
    options.table_structure_options.mode = TableFormerMode.ACCURATE
    options.table_structure_options.do_cell_matching = True
    converter = DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=options)})
    result = converter.convert(args.source, raises_on_error=True)
    if str(result.status.value) != "success":
        raise ValueError("Docling did not finish every page successfully")
    document = result.document
    pages = []
    pdf = pdfium.PdfDocument(args.source)
    ocr = None
    for number in range(1, page_count + 1):
        content = document.export_to_markdown(page_no=number)
        page = pdf[number - 1]
        text_page = page.get_textpage()
        native_text = text_page.get_text_range().replace("\r\n", "\n").strip()
        text_page.close()
        # Table recognition can omit cells: retain the native layer as separate source evidence.
        if native_text:
            content += "\n\n### Native PDF text (source fallback)\n\n" + native_text
        if options.do_ocr and len(native_text) < 150:
            if ocr is None:
                ocr = RapidOCR()
            bitmap = page.render(scale=2.0)
            output = ocr(np.asarray(bitmap.to_pil()))
            ocr_text = output.to_markdown() if output.txts else ""
            if ocr_text:
                content += "\n\n### Full-page OCR (image evidence; verify charts against PDF)\n\n" + ocr_text
            bitmap.close()
        page.close()
        tables = []
        for table in document.tables:
            if any(prov.page_no == number for prov in table.prov):
                tables.append(table.export_to_markdown(doc=document))
        pages.append({"pageNumber": number, "text": content,
                      "extractionMethod": "mixed" if options.do_ocr else "text", "tables": tables})
    pdf.close()
    if not any(page["text"].strip() for page in pages):
        raise ValueError("PDF extraction produced no usable text")
    destination = Path(args.destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_suffix(".tmp")
    temporary.write_text(json.dumps({"pageCount": page_count, "pages": pages}, ensure_ascii=False), encoding="utf-8")
    os.replace(temporary, destination)
    print(json.dumps({"pageCount": page_count, "output": str(destination)}))


if __name__ == "__main__":
    main()
