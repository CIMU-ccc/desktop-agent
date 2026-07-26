#target photoshop
app.displayDialogs = DialogModes.NO;

var inputFile = new File('E:/ComfyUI/output/DesktopAgent/Photoshop/character_side_stage3_masked_input.png');
var outputDir = new Folder('E:/ComfyUI/output/DesktopAgent/Photoshop');
if (!outputDir.exists) outputDir.create();
var documentRef = app.open(inputFile);
if (documentRef.activeLayer.isBackgroundLayer) documentRef.activeLayer.isBackgroundLayer = false;

var psdOptions = new PhotoshopSaveOptions();
psdOptions.layers = true;
documentRef.saveAs(new File(outputDir.fsName + '/character_side_stage3_final.psd'), psdOptions, true, Extension.LOWERCASE);
var pngOptions = new PNGSaveOptions();
pngOptions.interlaced = false;
documentRef.saveAs(new File(outputDir.fsName + '/character_side_stage3_final.png'), pngOptions, true, Extension.LOWERCASE);
documentRef.close(SaveOptions.DONOTSAVECHANGES);
