#target photoshop
app.displayDialogs = DialogModes.NO;

var inputFile = new File('E:/ComfyUI/output/DesktopAgent/Photoshop/character_back_stage3_final.png');
var outputDir = new Folder('E:/ComfyUI/output/DesktopAgent/Photoshop');
if (!outputDir.exists) outputDir.create();
var marker = new File(outputDir.fsName + '/character_back_stage3_tone_v1.done.txt');

try {
  if (!inputFile.exists) throw new Error('Transparent back asset not found: ' + inputFile.fsName);
  var documentRef = app.open(inputFile);
  if (documentRef.activeLayer.isBackgroundLayer) documentRef.activeLayer.isBackgroundLayer = false;

  var toneLayer = documentRef.activeLayer.duplicate();
  toneLayer.name = 'Non-destructive coat-only black tone match (-18 brightness, +8 contrast)';
  documentRef.activeLayer = toneLayer;

  // Coat and sleeves only. The polygon stops above the hair and bends around
  // both exposed hands; face/identity pixels are not present in this rear view.
  documentRef.selection.select([
    [220, 170], [190, 198], [171, 270], [160, 445], [169, 478],
    [190, 470], [190, 582], [375, 582], [375, 470], [395, 478],
    [405, 445], [397, 270], [370, 198], [320, 170]
  ]);
  documentRef.selection.feather(8);
  toneLayer.adjustBrightnessContrast(-18, 8);
  documentRef.selection.deselect();

  var psdOptions = new PhotoshopSaveOptions();
  psdOptions.layers = true;
  documentRef.saveAs(
    new File(outputDir.fsName + '/character_back_stage3_tone_v1.psd'),
    psdOptions,
    true,
    Extension.LOWERCASE
  );

  var pngOptions = new PNGSaveOptions();
  pngOptions.interlaced = false;
  documentRef.saveAs(
    new File(outputDir.fsName + '/character_back_stage3_tone_v1.png'),
    pngOptions,
    true,
    Extension.LOWERCASE
  );
  documentRef.close(SaveOptions.DONOTSAVECHANGES);

  marker.open('w');
  marker.write('OK: coat/sleeves tone matched darker. Head and exposed hand areas excluded; alpha retained.');
  marker.close();
} catch (error) {
  marker.open('w');
  marker.write('ERROR: ' + error.message);
  marker.close();
  throw error;
}
