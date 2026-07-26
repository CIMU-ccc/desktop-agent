#target photoshop
app.displayDialogs = DialogModes.NO;

var inputFile = new File('E:/ComfyUI/output/DesktopAgent/Photoshop/character_front_body_stage2_grabcut_preview.png');
var outputDir = new Folder('E:/ComfyUI/output/DesktopAgent/Photoshop');
if (!outputDir.exists) outputDir.create();

var documentRef = app.open(inputFile);
if (documentRef.activeLayer.isBackgroundLayer) documentRef.activeLayer.isBackgroundLayer = false;

var psdOptions = new PhotoshopSaveOptions();
psdOptions.layers = true;
documentRef.saveAs(new File(outputDir.fsName + '/character_front_body_stage2_final.psd'), psdOptions, true, Extension.LOWERCASE);

var pngOptions = new PNGSaveOptions();
pngOptions.interlaced = false;
documentRef.saveAs(new File(outputDir.fsName + '/character_front_body_stage2_final.png'), pngOptions, true, Extension.LOWERCASE);
documentRef.close(SaveOptions.DONOTSAVECHANGES);
